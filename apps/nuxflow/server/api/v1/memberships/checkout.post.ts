import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { subscriptions } from '@nuxflow/db/schema'
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { useDb } from '../../../utils/db'
import { assertSameHostReturnUrl } from '../../../utils/validate'
import { getMembershipTierByIdOrThrow } from '../../../utils/resource-queries'
import { resolveStringSetting, resolveBooleanSetting } from '../../../utils/settings'
import { resolveStripeProvider, resolveLemonSqueezyProvider, resolvePaddleProvider } from '../../../utils/payments/resolve'
import { conflict, httpError } from '../../../utils/response'
import { rethrowAsProviderError } from '../../../utils/errors'
import { rateLimit } from '../../../utils/rate-limit'
import { writeAuditLog } from '../../../utils/audit'
import { requireSiteId } from '../../../utils/site-context'
import { requirePlanFeature } from '../../../utils/hosting-plans'
import { withPendingOrder } from '../../../utils/orders'
import { toMinorUnits } from '../../../../shared/lib/money'

const bodySchema = z.object({
  tierId: z.string(),
  returnUrl: z.url(),
})

export default defineEventHandler(async (event) => {
  // Every branch below either calls out to a payment provider (customer lookup/creation,
  // checkout session/transaction creation) or writes a subscription row directly (the
  // free-tier path) — same cost profile as the other external-API-calling mutation routes
  // in this codebase (ai-*, user-invite), which all rate-limit themselves.
  await rateLimit(event, { limit: 10, windowMs: 60_000, keyPrefix: 'membership-checkout' })
  await requirePlanFeature(event, 'memberships')
  const session = await requireSession(event)
  const siteId = requireSiteId(event)
  const body = await parseBody(event, bodySchema)
  assertSameHostReturnUrl(event, body.returnUrl)

  const db = useDb(event)

  if (await resolveBooleanSetting(event, 'payments.signups_disabled')) {
    const msg = await resolveStringSetting(event, 'payments.signups_disabled_message')
    throw forbidden(msg || 'New signups are temporarily paused.')
  }

  const tier = await getMembershipTierByIdOrThrow(db, siteId, body.tierId)
  if (!tier.isActive) throw conflict('This membership tier is no longer available')

  const userId = session.user.id as string
  const userEmail = session.user.email as string
  const userName = (session.user.name ?? '') as string

  // Guard against a user holding multiple concurrent subscriptions (any tier, any
  // provider) on this site. Resubmitting for the *same* tier stays idempotent — it
  // falls through to the free-tier reactivation branch below, or (for paid tiers) simply
  // re-runs checkout against a provider that will recognize the existing customer.
  //
  // Known, accepted timing window: for paid tiers, this only reads current DB state —
  // the real `subscriptions` row for a paid checkout isn't written until the provider's
  // webhook lands after the customer completes the hosted checkout flow. Two
  // near-simultaneous checkout submissions for two *different* paid tiers can both pass
  // this guard before either webhook arrives, producing two real provider subscriptions.
  // Closing this fully would need real distributed locking across a request that
  // inherently spans an external redirect — disproportionate for what a webhook-driven
  // activation design accepts as a rare edge case; each webhook's own atomic upsert still
  // prevents any resulting *data* corruption, this guard just can't be a hard guarantee.
  const existingActiveSub = await db.query.subscriptions.findFirst({
    where: and(
      eq(subscriptions.siteId, siteId),
      eq(subscriptions.userId, userId),
      inArray(subscriptions.status, ['active', 'trialing']),
      or(isNull(subscriptions.currentPeriodEnd), sql`datetime(${subscriptions.currentPeriodEnd}) > datetime('now')`),
    ),
  })
  const existingIsFree = existingActiveSub
    ? existingActiveSub.providerSubscriptionId.startsWith('free_') && !existingActiveSub.providerSubscriptionId.startsWith('free_once_')
    : false
  const existingIsOneTime = existingActiveSub
    ? existingActiveSub.providerSubscriptionId.startsWith('free_once_')
    : false
  // Block duplicate recurring paid subscriptions, but allow upgrading from a free or
  // one-time membership (free rows are cancelled cleanly; one-time memberships have no
  // recurring billing portal to change plan in).
  if (existingActiveSub && existingActiveSub.tierId !== tier.id && !existingIsFree && !existingIsOneTime) {
    throw conflict('You already have an active membership subscription. Manage or cancel it from your account page before subscribing to a different plan.')
  }
  if (existingActiveSub && existingActiveSub.tierId !== tier.id && existingIsFree && tier.price === 0) {
    await db.update(subscriptions)
      .set({ status: 'cancelled', cancelledAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
      .where(and(eq(subscriptions.id, existingActiveSub.id), eq(subscriptions.siteId, siteId)))
  }

  // If the tier is free (price = 0), activate the subscription locally immediately.
  // Uses an atomic upsert (backed by the partial idx_subscriptions_unique_free_tier
  // index) rather than a check-then-write — two concurrent requests for the same free
  // tier would otherwise both see "no existing row" before either commits, inserting
  // duplicate subscriptions.
  if (tier.price === 0) {
    const periodStart = new Date().toISOString()
    const periodEnd = new Date(Date.now() + 100 * 365 * 24 * 60 * 60 * 1000).toISOString()

    // `newId` lets us tell insert vs. conflict-triggered update apart without a second
    // read, the same trick upsertSubscriptionFromWebhook uses: on a real insert
    // `RETURNING id` is the id just generated; on a conflict, `id` is untouched by the
    // SET clause below, so it comes back as the pre-existing row's id instead.
    const newId = ulid()
    const [row] = await db.insert(subscriptions).values({
      id: newId,
      siteId,
      userId,
      tierId: tier.id,
      provider: 'stripe',
      providerSubscriptionId: `free_${ulid()}`,
      status: 'active',
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
    }).onConflictDoUpdate({
      target: [subscriptions.siteId, subscriptions.userId, subscriptions.tierId],
      // SQLite requires an ON CONFLICT target's WHERE clause to textually match a
      // partial unique index's own WHERE for the conflict to resolve against it — this
      // must stay identical to idx_subscriptions_unique_free_tier's definition in
      // packages/db/src/schema/payments.ts.
      targetWhere: sql`substr(provider_subscription_id, 1, 5) = 'free_'`,
      set: {
        status: 'active',
        currentPeriodStart: periodStart,
        currentPeriodEnd: periodEnd,
        // Re-joining after cancelling: a live membership again, which can be cancelled again.
        cancelledAt: null,
        cancelAtPeriodEnd: false,
        updatedAt: sql`(datetime('now'))`,
      },
    }).returning({ id: subscriptions.id })

    await writeAuditLog(event, userId, {
      action: row?.id === newId ? 'create' : 'update',
      resource: 'subscription',
      resourceId: row?.id ?? newId,
      after: { tierId: tier.id, provider: 'stripe', status: 'active' },
    })

    // Back with ?subscribed=1, so the page says the membership is active (QA BUG-035).
    return { url: subscribedUrl(body.returnUrl) }
  }

  // Resolve payment integration dynamically (per-tenant override of env variables).
  // A tier can only be checked out through the provider it is actually synced to
  // (stripePriceId / lsVariantId / paddleProductId) — picking by global "whichever
  // provider has credentials first" priority instead would fail a tier that's fully
  // synced to, say, Paddle just because Stripe also happens to be configured. When a
  // tier is synced to more than one provider, prefer Stripe > Lemon Squeezy > Paddle
  // among only the ones it's actually synced to.
  const [stripe, ls, paddle] = await Promise.all([
    resolveStripeProvider(event),
    resolveLemonSqueezyProvider(event),
    resolvePaddleProvider(event),
  ])

  // A transient provider outage here happens at exactly the moment a customer is trying to
  // pay — surface it as a clean 502 with a real message instead of letting it bubble up as
  // an unhandled exception, matching the pattern subscription.delete.ts already uses.
  try {
    if (stripe && tier.stripePriceId) {
      const customerId = (await stripe.findCustomerForSite(userEmail, siteId))?.id
        ?? (await stripe.createCustomer(userEmail, userName, siteId)).id
      // A one-time price can't go through a subscription checkout: Stripe refuses it.
      if (tier.interval === 'one_time') {
        const priceId = tier.stripePriceId
        const order = {
          email: userEmail,
          name: userName,
          userId,
          currency: tier.currency,
          lines: [{ kind: 'tier' as const, refId: tier.id, name: tier.name, quantity: 1, unitMinor: toMinorUnits(tier.price, tier.currency) }],
        }
        const checkoutSession = await withPendingOrder(event, order, ({ id: orderId }) => stripe.createPaymentCheckout({
          customerId,
          priceId,
          successUrl: subscribedUrl(body.returnUrl),
          cancelUrl: body.returnUrl,
          metadata: { nuxflowKind: 'tier', userId, siteId, tierId: tier.id, orderId },
          allowPromotionCodes: Boolean(tier.allowPromotionCodes),
        }))
        return { url: checkoutSession.url }
      }
      const checkoutSession = await stripe.createCheckoutSession({
        customerId,
        priceId: tier.stripePriceId,
        successUrl: subscribedUrl(body.returnUrl),
        cancelUrl: body.returnUrl,
        metadata: { userId, siteId, tierId: tier.id },
        ...(tier.trialPeriodDays && tier.trialPeriodDays > 0 ? { trialDays: tier.trialPeriodDays } : {}),
        ...(tier.allowPromotionCodes ? { allowPromotionCodes: true } : {}),
      })
      return { url: checkoutSession.url }
    }

    // Lemon Squeezy and Paddle orders aren't handled (their webhooks here are subscription
    // events only): someone would pay for a one-time tier and get nothing.
    if (tier.interval === 'one_time') {
      throw conflict('One-time memberships can only be bought through Stripe. Set up Stripe in Settings → Payments to sell this one.')
    }

    if (ls && tier.lsVariantId) {
      const result = await ls.createCheckout({
        variantId: tier.lsVariantId,
        email: userEmail,
        customData: { user_id: userId, site_id: siteId },
      })
      return { url: result.data.attributes.url }
    }

    if (paddle && tier.paddleProductId) {
      const transaction = await paddle.createTransaction({
        priceId: tier.paddleProductId,
        customData: { user_id: userId, site_id: siteId, tier_id: tier.id },
        returnUrl: subscribedUrl(body.returnUrl),
      })
      return { url: transaction.data.checkout.url }
    }
  } catch (err) {
    rethrowAsProviderError(err, 'checkout')
  }

  if (!stripe && !ls && !paddle) {
    throw httpError({ status: 503, message: 'No payment provider is configured' })
  }

  throw conflict(`"${tier.name}" has not been synced to any of the currently configured payment providers. Sync this tier to a configured provider (or configure the provider it's already synced to) before selling it.`)
})

/** Back on the page after paying: `?subscribed=1` tells it to wait for the webhook. */
function subscribedUrl(returnUrl: string): string {
  const url = new URL(returnUrl)
  url.searchParams.set('subscribed', '1')
  return url.toString()
}
