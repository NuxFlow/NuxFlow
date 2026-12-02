import { defineEventHandler, getHeader, getRouterParam, readRawBody } from 'h3'
import type { H3Event } from 'h3'
import type { StripeProvider } from '../../../../utils/payments/stripe'
import { getStripeProvider, getLemonSqueezyProvider, getPaddleProvider } from '../../../../utils/payments/resolve'
import { upsertSubscriptionFromWebhook, cancelSubscriptionFromWebhook, assertWebhookSiteMatch, requireWebhookSecret, WebhookForOtherSite } from '../../../../utils/payments/webhook-sync'
import { rateLimit } from '../../../../utils/rate-limit'
import { handleChargeRefunded, handleOneOffCheckoutCompleted, handleOneOffCheckoutExpired, type StripeCheckoutSession } from '../../../../utils/booking-webhooks'

const STATUS_MAP_ACTIVE_TRIAL_PASTDUE_UNPAID = {
  active: 'active', trialing: 'trialing', past_due: 'past_due', unpaid: 'unpaid',
} as const

// ── Stripe ───────────────────────────────────────────────────────────────────

async function handleStripeWebhook(event: H3Event, rawBody: string) {
  const stripe = await getStripeProvider(event)
  const stripeWebhookSecret = await requireWebhookSecret(event, 'payments.stripe_webhook_secret', 'stripeWebhookSecret', 'Stripe')
  const sig = getHeader(event, 'stripe-signature') ?? ''

  let stripeEvent: Awaited<ReturnType<StripeProvider['constructWebhookEvent']>>
  try {
    stripeEvent = await stripe.constructWebhookEvent(rawBody, sig, stripeWebhookSecret as string)
  } catch {
    throw badRequest('Invalid Stripe webhook signature')
  }

  const statusMap: Record<string, 'active' | 'cancelled' | 'past_due' | 'trialing' | 'unpaid'> = {
    // Not paid yet (incomplete), never paid (incomplete_expired) or paused: no access.
    ...STATUS_MAP_ACTIVE_TRIAL_PASTDUE_UNPAID, canceled: 'cancelled', incomplete: 'past_due', incomplete_expired: 'cancelled', paused: 'past_due',
  }

  switch (stripeEvent.type) {
    case 'checkout.session.expired': {
      await handleOneOffCheckoutExpired(event, stripeEvent.data.object as StripeCheckoutSession)
      break
    }
    case 'charge.refunded': {
      await handleChargeRefunded(event, stripeEvent.data.object)
      break
    }
    case 'checkout.session.completed': {
      const session = stripeEvent.data.object as {
        id: string; customer: string | null; subscription: string | null
        metadata: Record<string, string>
        payment_status: string
      }
      // One-off payments (bookings, class passes, one-time tiers) have no subscription.
      if (await handleOneOffCheckoutCompleted(event, session)) break
      // Only handle subscription checkouts — and not the hosting platform's own sign-ups,
      // which have their own webhook (api/accounts/hosting/stripe-webhook.post.ts).
      if (!session.subscription || session.metadata?.nuxflowHosting === '1') break
      const userId = session.metadata?.userId
      if (!userId) {
        console.warn('[stripe-webhook] checkout.session.completed missing userId in metadata')
        break
      }
      assertWebhookSiteMatch(event, session.metadata?.siteId)

      // Fetch the subscription from Stripe to get full details
      let stripeSub: Awaited<ReturnType<StripeProvider['getSubscription']>>
      try {
        stripeSub = await stripe.getSubscription(session.subscription)
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        console.error('[stripe-webhook] Failed to fetch subscription', detail)
        // A transient failure here (rate limit, network blip) must not be swallowed as a
        // 200 — Stripe treats 2xx as "delivered" and stops retrying, which would
        // permanently leave this subscription unsynced despite a successful payment.
        // Throwing surfaces a non-2xx response so Stripe's own retry/backoff picks it
        // back up; the redelivery is safe to reprocess now that the upsert is an atomic
        // conflict-safe operation (see webhook-sync.ts).
        throw httpError({ status: 502, message: `Failed to fetch Stripe subscription ${session.subscription}: ${detail}` })
      }
      // Current API versions carry the billing period on each subscription item
      // rather than on the subscription itself.
      const stripeSubItem = stripeSub.items.data[0]

      await upsertSubscriptionFromWebhook(event, {
        provider: 'stripe',
        userId,
        providerSubscriptionId: stripeSub.id,
        providerCustomerId: typeof stripeSub.customer === 'string' ? stripeSub.customer : stripeSub.customer.id,
        status: statusMap[stripeSub.status] ?? 'past_due',
        tierLookupId: stripeSubItem?.price?.id,
        currentPeriodStart: stripeSubItem ? new Date(stripeSubItem.current_period_start * 1000).toISOString() : undefined,
        currentPeriodEnd: stripeSubItem ? new Date(stripeSubItem.current_period_end * 1000).toISOString() : undefined,
        cancelAtPeriodEnd: stripeSub.cancel_at_period_end,
        pushOnActivation: true,
      })
      break
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated': {
      const eventSub = stripeEvent.data.object as unknown as { id: string; metadata: Record<string, string> }
      if (eventSub.metadata?.nuxflowHosting === '1') break
      const userId = eventSub.metadata?.userId
      if (!userId) {
        console.warn('[stripe-webhook] subscription event missing userId in metadata')
        break
      }
      assertWebhookSiteMatch(event, eventSub.metadata?.siteId)

      // Re-fetch current state rather than trusting the embedded payload — Stripe (like
      // every provider here) gives no delivery-order guarantee across webhook events, so a
      // `*.updated` event carrying stale "still active" data can arrive AFTER a `*.deleted`
      // event for the same subscription already cancelled it, silently reactivating paid
      // access with no trace. Mirrors the same defensive re-fetch checkout.session.completed
      // already does above.
      let stripeSub: Awaited<ReturnType<StripeProvider['getSubscription']>>
      try {
        stripeSub = await stripe.getSubscription(eventSub.id)
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        console.error('[stripe-webhook] Failed to fetch subscription', detail)
        throw httpError({ status: 502, message: `Failed to fetch Stripe subscription ${eventSub.id}: ${detail}` })
      }
      const stripeSubItem = stripeSub.items.data[0]

      await upsertSubscriptionFromWebhook(event, {
        provider: 'stripe',
        userId,
        providerSubscriptionId: stripeSub.id,
        providerCustomerId: typeof stripeSub.customer === 'string' ? stripeSub.customer : stripeSub.customer.id,
        status: statusMap[stripeSub.status] ?? 'past_due',
        tierLookupId: stripeSubItem?.price?.id,
        currentPeriodStart: stripeSubItem ? new Date(stripeSubItem.current_period_start * 1000).toISOString() : undefined,
        currentPeriodEnd: stripeSubItem ? new Date(stripeSubItem.current_period_end * 1000).toISOString() : undefined,
        // Syncs the flag if the customer cancels via Stripe's own customer portal (or
        // reactivates before the period ends) rather than through our own cancel route —
        // this is the one provider we re-fetch fresh enough state from to know either way.
        cancelAtPeriodEnd: stripeSub.cancel_at_period_end,
        pushOnActivation: true,
      })
      break
    }
    case 'customer.subscription.deleted': {
      const sub = stripeEvent.data.object as { id: string; metadata?: Record<string, string> }
      if (sub.metadata?.nuxflowHosting === '1') break
      assertWebhookSiteMatch(event, sub.metadata?.siteId)
      await cancelSubscriptionFromWebhook(event, { provider: 'stripe', providerSubscriptionId: sub.id })
      break
    }
    default:
      // eslint-disable-next-line no-console -- informational: Stripe sends every event type, most aren't ours
      console.log('[stripe-webhook] unhandled event type:', stripeEvent.type)
  }
}

// ── Lemon Squeezy ────────────────────────────────────────────────────────────

async function handleLemonSqueezyWebhook(event: H3Event, rawBody: string) {
  const ls = await getLemonSqueezyProvider(event)
  const lsWebhookSecret = await requireWebhookSecret(event, 'payments.ls_webhook_secret', 'lsWebhookSecret', 'Lemon Squeezy')
  const sig = getHeader(event, 'x-signature') ?? ''

  const valid = await ls.verifyWebhook(rawBody, sig, lsWebhookSecret as string)
  if (!valid) throw badRequest('Invalid Lemon Squeezy webhook signature')

  const payload = JSON.parse(rawBody) as {
    meta: { event_name: string; custom_data?: { user_id?: string; site_id?: string } }
    data: { id: string; attributes: { status: string; customer_id: number; variant_id: number; renews_at: string | null } }
  }

  const userId = payload.meta.custom_data?.user_id
  if (!userId) return
  assertWebhookSiteMatch(event, payload.meta.custom_data?.site_id)

  const eventName = payload.meta.event_name
  const sub = payload.data

  if (['subscription_created', 'subscription_updated', 'subscription_resumed', 'subscription_cancelled', 'subscription_expired'].includes(eventName)) {
    const statusMap: Record<string, 'active' | 'cancelled' | 'past_due' | 'trialing' | 'unpaid'> = {
      ...STATUS_MAP_ACTIVE_TRIAL_PASTDUE_UNPAID, on_trial: 'trialing', cancelled: 'cancelled', expired: 'cancelled', paused: 'past_due',
    }
    // Re-fetch current state — LS gives no delivery-order guarantee across webhook events
    // and no timestamp on webhooks, so trusting the embedded payload risks stale reactivation
    // or replay of an old subscription_cancelled event.
    const fresh = await ls.getSubscription(sub.id)
    const periodEnd = fresh.attributes.renews_at ?? fresh.attributes.ends_at ?? fresh.attributes.trial_ends_at ?? undefined
    if (fresh.attributes.status === 'expired') {
      await cancelSubscriptionFromWebhook(event, { provider: 'lemonsqueezy', providerSubscriptionId: fresh.id })
      return
    }
    if (fresh.attributes.status === 'cancelled') {
      const stillInPeriod = Boolean(fresh.attributes.ends_at && new Date(fresh.attributes.ends_at).getTime() > Date.now())
      if (!stillInPeriod) {
        await cancelSubscriptionFromWebhook(event, { provider: 'lemonsqueezy', providerSubscriptionId: fresh.id })
        return
      }
      await upsertSubscriptionFromWebhook(event, {
        provider: 'lemonsqueezy',
        userId,
        providerSubscriptionId: fresh.id,
        providerCustomerId: String(fresh.attributes.customer_id),
        status: 'active',
        tierLookupId: String(fresh.attributes.variant_id),
        currentPeriodEnd: fresh.attributes.ends_at ?? undefined,
        cancelAtPeriodEnd: true,
        pushOnActivation: false,
      })
      return
    }
    await upsertSubscriptionFromWebhook(event, {
      provider: 'lemonsqueezy',
      userId,
      providerSubscriptionId: fresh.id,
      providerCustomerId: String(fresh.attributes.customer_id),
      status: statusMap[fresh.attributes.status] ?? 'past_due',
      tierLookupId: String(fresh.attributes.variant_id),
      currentPeriodEnd: periodEnd,
      cancelAtPeriodEnd: false,
      pushOnActivation: eventName === 'subscription_created',
    })
  }
}

// ── Paddle ───────────────────────────────────────────────────────────────────

async function handlePaddleWebhook(event: H3Event, rawBody: string) {
  const paddle = await getPaddleProvider(event)
  const paddleWebhookSecret = await requireWebhookSecret(event, 'payments.paddle_webhook_secret', 'paddleWebhookSecret', 'Paddle')
  const sig = getHeader(event, 'paddle-signature') ?? ''

  const valid = await paddle.verifyWebhook(rawBody, sig, paddleWebhookSecret as string)
  if (!valid) throw badRequest('Invalid Paddle webhook signature')

  const payload = JSON.parse(rawBody) as {
    event_type: string
    data: {
      id: string; status: string; customer_id: string
      custom_data?: { user_id?: string; site_id?: string }
      items?: Array<{ price: { id: string } }>
      current_billing_period?: { starts_at: string; ends_at: string } | null
      canceled_at?: string | null
    }
  }

  const userId = payload.data.custom_data?.user_id
  if (!userId) return
  assertWebhookSiteMatch(event, payload.data.custom_data?.site_id)

  const sub = payload.data

  // subscription.resumed is Paddle's own distinct event for a paused subscription coming
  // back (the counterpart to subscription.paused below) — without it here, a member who
  // resumes billing after a pause stays stuck at status: 'cancelled' forever, since
  // neither this branch nor the cancel branch below would ever match that event type.
  if (['subscription.created', 'subscription.updated', 'subscription.activated', 'subscription.resumed'].includes(payload.event_type)) {
    const statusMap: Record<string, 'active' | 'cancelled' | 'past_due' | 'trialing' | 'unpaid'> = {
      ...STATUS_MAP_ACTIVE_TRIAL_PASTDUE_UNPAID, canceled: 'cancelled', paused: 'cancelled',
    }
    // Re-fetch current state — Paddle gives no delivery-order guarantee across webhook
    // events either; trusting the embedded payload risks the same stale-reactivation
    // window described in the Stripe handler above.
    const fresh = await paddle.getSubscription(sub.id)
    await upsertSubscriptionFromWebhook(event, {
      provider: 'paddle',
      userId,
      providerSubscriptionId: fresh.id,
      providerCustomerId: fresh.customer_id,
      status: statusMap[fresh.status] ?? 'past_due',
      tierLookupId: fresh.items?.[0]?.price?.id,
      currentPeriodStart: fresh.current_billing_period?.starts_at,
      currentPeriodEnd: fresh.current_billing_period?.ends_at,
      pushOnActivation: payload.event_type === 'subscription.activated',
    })
  } else if (payload.event_type === 'subscription.canceled' || payload.event_type === 'subscription.paused') {
    // Paddle sends a distinct `subscription.paused` event (dunning exhaustion, or an
    // API-initiated pause) that carries no `subscription.updated`/`.activated` alongside
    // it — treat it the same as a cancellation for access-control purposes, since
    // checkContentAccess() only grants access to 'active'/'trialing' subscriptions and a
    // paused subscription should stop gating access just like a genuinely cancelled one.
    await cancelSubscriptionFromWebhook(event, {
      provider: 'paddle',
      providerSubscriptionId: sub.id,
      cancelledAt: sub.canceled_at ?? undefined,
    })
  }
}

// ── Main handler ─────────────────────────────────────────────────────────────

export default defineEventHandler(async (event) => {
  // Every request here does real work (a resolveSetting() DB round trip that decrypts a
  // sensitive setting, then signature verification) before an invalid one is rejected, so
  // this endpoint needs the same rate-limit floor as other credential-adjacent routes.
  // There's no per-tenant identity available pre-verification, so this is IP-based like
  // the auth endpoints in 04.auth-override.ts. 100/minute is generous enough to absorb a
  // legitimate provider's retry/backoff burst (Stripe in particular can send a lot of
  // events in a short window during a payment surge) while still bounding a hostile flood.
  await rateLimit(event, { limit: 100, windowMs: 60_000, keyPrefix: 'payment-webhook' })

  const provider = getRouterParam(event, 'provider')
  const rawBody = await readRawBody(event) ?? ''

  try {
    switch (provider) {
      case 'stripe':
        await handleStripeWebhook(event, rawBody)
        break
      case 'lemonsqueezy':
        await handleLemonSqueezyWebhook(event, rawBody)
        break
      case 'paddle':
        await handlePaddleWebhook(event, rawBody)
        break
      default:
        throw badRequest(`Unknown provider: ${provider}`)
    }
  } catch (err) {
    // Signature was valid, but the event is another site's (or not NuxFlow's at all) —
    // acknowledge so the provider stops retrying; see WebhookForOtherSite.
    if (err instanceof WebhookForOtherSite) {
      // eslint-disable-next-line no-console -- informational: an expected, acknowledged event
      console.log(`[${provider}-webhook] ignored: ${err.message}`)
      return { received: true, ignored: true }
    }
    throw err
  }

  return { received: true }
})
