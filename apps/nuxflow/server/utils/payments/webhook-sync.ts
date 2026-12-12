import type { H3Event } from 'h3'
import { and, eq, ne, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { membershipTiers, subscriptions, users } from '@nuxflow/db/schema'
import { useDb } from '../db'
import { resolveStringSetting, resolveBooleanSetting } from '../settings'
import { notifySiteRole, sendNotification } from '../notify'
import { writeAuditLog } from '../audit'
import type { PaymentProviderName, SubscriptionStatus } from './types'
import { requireSiteId } from '../site-context'
import { httpError } from '../response'
import type { Db } from '../db'

/**
 * A member who starts a paid membership leaves their free one behind: it ends, as it does
 * when they switch to another free tier, so the account shows one membership and they
 * aren't left holding a free row they can't see or cancel (QA BUG-034). Only true free
 * tiers (`free_`, not `free_once_`, which is a paid one-time membership).
 */
export async function endReplacedFreeTiers(db: Db, siteId: string, userId: string, keepTierId: string | null): Promise<void> {
  const now = new Date().toISOString()
  await db.update(subscriptions)
    .set({ status: 'cancelled', cancelledAt: now, updatedAt: now })
    .where(and(
      eq(subscriptions.siteId, siteId),
      eq(subscriptions.userId, userId),
      sql`substr(${subscriptions.providerSubscriptionId}, 1, 5) = 'free_'`,
      sql`substr(${subscriptions.providerSubscriptionId}, 1, 10) != 'free_once_'`,
      sql`${subscriptions.status} in ('active', 'trialing')`,
      ...(keepTierId ? [ne(subscriptions.tierId, keepTierId)] : []),
    ))
}

// The column each provider's webhook payload actually resolves a membership tier by.
const TIER_LOOKUP_COLUMN = {
  stripe: membershipTiers.stripePriceId,
  lemonsqueezy: membershipTiers.lsVariantId,
  paddle: membershipTiers.paddleProductId,
} as const

export interface SubscriptionUpsert {
  provider: PaymentProviderName
  userId: string
  providerSubscriptionId: string
  providerCustomerId: string
  status: SubscriptionStatus
  /** priceId / variantId / productId — whichever field this provider's payload carries */
  tierLookupId?: string
  currentPeriodStart?: string
  currentPeriodEnd?: string
  /**
   * Only pass this when the caller actually re-fetched fresh state carrying this signal
   * (currently just Stripe's `*.created`/`*.updated` handlers, via `stripeSub.cancel_at_period_end`
   * — see [provider].post.ts). Leaving it `undefined` (LemonSqueezy/Paddle's `*.updated`
   * handlers don't parse an equivalent field from their payload) skips writing this column
   * at all on conflict, rather than defaulting to `false` and clobbering whatever
   * subscription.delete.ts already set when the user cancelled through our own UI.
   */
  cancelAtPeriodEnd?: boolean
  /**
   * Whether this webhook's specific event type represents a fresh activation worth
   * notifying about. Only takes effect when this call turns out to be an insert (no
   * existing row) — each provider decides this from its own event-type vocabulary
   * (e.g. Lemon Squeezy and Paddle only push on their "created"/"activated" event,
   * not on "updated"/"resumed" even though those also land in this same upsert path).
   */
  pushOnActivation: boolean
}

export interface SubscriptionCancellation {
  provider: PaymentProviderName
  providerSubscriptionId: string
  cancelledAt?: string
}

/**
 * Verifies the tenant a webhook event claims to belong to (read from a field the
 * provider actually signed — Stripe/LS/Paddle metadata set at checkout, see
 * memberships/checkout.post.ts) matches the site this request resolved to
 * (`event.context.siteId`, derived from the — attacker-controllable — `Host` header).
 *
 * A valid provider signature only proves the payload came from that provider using
 * some site's configured secret; it says nothing about which tenant the event was
 * meant for. Two sites sharing a provider account/secret (a shared payment account, or
 * the documented env-var fallback in `resolveSetting`) would otherwise let a webhook
 * for Site A's subscription be applied to whatever site the request's Host header
 * currently resolves to — including a replay of a legitimately-signed payload against
 * a different Host. Call this before every DB write these handlers make.
 */
export function assertWebhookSiteMatch(event: H3Event, payloadSiteId: string | undefined | null): void {
  const contextSiteId = event.context.siteId ?? undefined
  if (!payloadSiteId || !contextSiteId || payloadSiteId !== contextSiteId) {
    throw new WebhookForOtherSite(`Webhook event belongs to site ${payloadSiteId ?? '(none)'}, not ${contextSiteId ?? '(none)'}`)
  }
}

/**
 * Thrown by assertWebhookSiteMatch. The webhook route answers it with a 2xx and ignores
 * the event rather than failing: a provider account shared by several sites (the
 * operator's own sites all use the deployment's keys) delivers *every* event to *every*
 * registered endpoint, and an error response makes the provider retry for days and then
 * disable the endpoint — taking down webhooks for the site it does belong to as well.
 */
export class WebhookForOtherSite extends Error {}

/**
 * Resolves a payment provider's webhook signing secret from site settings and throws the
 * standard 503 when it's empty — never verify a signature against an empty secret, since
 * Stripe's SDK (and a bare HMAC, for LemonSqueezy/Paddle) both accept a zero-length key
 * without error, which would make the signature check trivially forgeable by anyone.
 * Shared by every provider's handler in [provider].post.ts.
 */
export async function requireWebhookSecret(event: H3Event, settingKey: string, envKey: string, providerLabel: string): Promise<string> {
  const secret = await resolveStringSetting(event, settingKey, envKey)
  if (!secret) {
    throw httpError({ status: 503, message: `${providerLabel} webhook secret is not configured` })
  }
  return secret as string
}

async function maybeSendPaymentPush(event: H3Event, siteId: string, userId: string, tierName: string | undefined) {
  if (!(await resolveBooleanSetting(event, 'push.events.payment_confirmation'))) return
  await sendNotification({
    siteId,
    userId,
    type: 'payment_confirmation',
    title: 'Subscription confirmed',
    body: tierName ? `You're now subscribed to ${tierName}.` : 'Your subscription is now active.',
    pushUrl: '/account',
  }, event).catch(err => console.error('[notify] Payment notification failed:', err))
}

type MembershipChange = 'joined' | 'payment_failed' | 'cancelled'

/**
 * Tells the site's admins about a membership change. Only on a real change (callers compare
 * with the stored status first), so a provider redelivering the same webhook notifies once.
 */
async function notifyMembershipChange(event: H3Event, siteId: string, userId: string, change: MembershipChange, tierName: string | null | undefined): Promise<void> {
  const user = await useDb(event).query.users.findFirst({ where: eq(users.id, userId), columns: { name: true, email: true } })
  const who = user ? `${user.name} (${user.email})` : 'A member'
  const plan = tierName ? ` — ${tierName}` : ''
  const text: Record<MembershipChange, { title: string; body: string }> = {
    joined: { title: 'New member', body: `${who} joined${plan}.` },
    payment_failed: { title: 'Membership payment failed', body: `A payment from ${who} didn't go through${plan}. The provider retries it automatically.` },
    cancelled: { title: 'Membership ended', body: `${who}'s membership ended${plan}.` },
  }
  await notifySiteRole(event, {
    siteId,
    minRole: 'admin',
    type: 'membership.change',
    ...text[change],
    pushUrl: '/admin/memberships',
    actionLabel: 'See members',
  }).catch(err => console.error('[notify] Membership notification failed:', err))
}

/**
 * Upserts a subscription row from a verified webhook event. Shared across all three
 * providers — the tier lookup, existing-row check, insert/update, and activation push
 * are identical in shape; only the raw payload parsing that produces a SubscriptionUpsert
 * differs per provider, and stays in each provider's own webhook handler.
 */
export async function upsertSubscriptionFromWebhook(event: H3Event, evt: SubscriptionUpsert): Promise<void> {
  const db = useDb(event)
  const siteId = requireSiteId(event)

  const tier = evt.tierLookupId
    ? await db.query.membershipTiers.findFirst({
        where: and(eq(membershipTiers.siteId, siteId), eq(TIER_LOOKUP_COLUMN[evt.provider], evt.tierLookupId)),
      })
    : null

  // Providers redeliver webhooks with no ordering guarantee — Stripe always sends both
  // checkout.session.completed and customer.subscription.created for one checkout, and
  // either can arrive first or arrive concurrently. A separate existence-check-then-write
  // (the previous approach here) lets two concurrent deliveries both see "no existing
  // row" before either commits, inserting duplicate subscription rows and double-sending
  // the activation push. This does the whole thing as one atomic upsert instead: the
  // unique index on (site_id, provider, provider_subscription_id) makes a genuine insert
  // and a conflict-triggered update mutually exclusive at the SQLite level, so only one
  // concurrent delivery for the same subscription can ever "win" the insert.
  //
  // `newId` lets us tell which branch actually happened without a second read: on a real
  // insert `RETURNING id` is the id we just generated; on a conflict, `id` is left
  // untouched by the SET clause below, so it comes back as the pre-existing row's id.
  // What it was before, to tell admins about real changes only (not a redelivery).
  const before = await db.query.subscriptions.findFirst({
    where: and(eq(subscriptions.siteId, siteId), eq(subscriptions.provider, evt.provider), eq(subscriptions.providerSubscriptionId, evt.providerSubscriptionId)),
    columns: { status: true },
  })

  const newId = ulid()
  const [row] = await db.insert(subscriptions).values({
    id: newId,
    siteId,
    userId: evt.userId,
    tierId: tier?.id ?? null,
    provider: evt.provider,
    providerSubscriptionId: evt.providerSubscriptionId,
    providerCustomerId: evt.providerCustomerId,
    status: evt.status,
    currentPeriodStart: evt.currentPeriodStart,
    currentPeriodEnd: evt.currentPeriodEnd,
    cancelAtPeriodEnd: evt.cancelAtPeriodEnd ?? false,
  })
    .onConflictDoUpdate({
      target: [subscriptions.siteId, subscriptions.provider, subscriptions.providerSubscriptionId],
      set: {
        status: evt.status,
        // Only when the price matched a tier. A tier whose price was edited keeps the old
        // price on existing subscriptions, which no longer matches: they keep their tier.
        ...(tier ? { tierId: tier.id } : {}),
        currentPeriodStart: evt.currentPeriodStart,
        currentPeriodEnd: evt.currentPeriodEnd,
        updatedAt: sql`(datetime('now'))`,
        ...(evt.cancelAtPeriodEnd !== undefined ? { cancelAtPeriodEnd: evt.cancelAtPeriodEnd } : {}),
      },
    })
    .returning({ id: subscriptions.id })

  const wasInsert = row?.id === newId
  if (evt.status === 'active' || evt.status === 'trialing') await endReplacedFreeTiers(db, siteId, evt.userId, tier?.id ?? null)

  // No real "acting user" for a webhook-driven system event — `userId: null` is the
  // honest attribution (see buildAuditLogInsert's comment); the affected user and
  // provider/tier details still live in `after` for the audit trail to be useful.
  await writeAuditLog(event, null, {
    action: wasInsert ? 'create' : 'update',
    resource: 'subscription',
    resourceId: row?.id ?? newId,
    after: {
      provider: evt.provider,
      userId: evt.userId,
      providerSubscriptionId: evt.providerSubscriptionId,
      status: evt.status,
      tierId: tier?.id ?? null,
    },
  })

  if (wasInsert && evt.pushOnActivation && (evt.status === 'active' || evt.status === 'trialing')) {
    await maybeSendPaymentPush(event, siteId, evt.userId, tier?.name)
  }

  const live = (s: string | undefined) => s === 'active' || s === 'trialing'
  const failing = (s: string | undefined) => s === 'past_due' || s === 'unpaid'
  if (live(evt.status) && !live(before?.status) && !failing(before?.status)) {
    await notifyMembershipChange(event, siteId, evt.userId, 'joined', tier?.name)
  }
  else if (failing(evt.status) && !failing(before?.status)) {
    await notifyMembershipChange(event, siteId, evt.userId, 'payment_failed', tier?.name)
  }
}

/** Marks a subscription cancelled from a verified webhook event. */
export async function cancelSubscriptionFromWebhook(event: H3Event, evt: SubscriptionCancellation): Promise<void> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const before = await db.query.subscriptions.findFirst({
    where: and(eq(subscriptions.siteId, siteId), eq(subscriptions.provider, evt.provider), eq(subscriptions.providerSubscriptionId, evt.providerSubscriptionId)),
    columns: { status: true, userId: true, tierId: true },
  })
  const [row] = await db.update(subscriptions)
    .set({
      status: 'cancelled',
      // 'cancelled' with cancelAtPeriodEnd still true is a contradictory state — this is
      // the real, final cancellation (the provider's own end-of-period event), so clear it.
      cancelAtPeriodEnd: false,
      // Stripe's customer.subscription.deleted carries no cancellation timestamp of its
      // own, so a redelivery of the same event (providers retry webhooks) would otherwise
      // recompute new Date().toISOString() on every retry and overwrite the true
      // cancellation time with the reprocessing time. COALESCE makes a redelivered event a
      // true no-op on this column once it's already set.
      cancelledAt: sql`COALESCE(${subscriptions.cancelledAt}, ${evt.cancelledAt ?? new Date().toISOString()})`,
    })
    .where(and(
      eq(subscriptions.siteId, siteId),
      eq(subscriptions.providerSubscriptionId, evt.providerSubscriptionId),
      eq(subscriptions.provider, evt.provider),
    ))
    .returning({ id: subscriptions.id })

  // See upsertSubscriptionFromWebhook above for why userId is null here.
  await writeAuditLog(event, null, {
    action: 'cancel',
    resource: 'subscription',
    resourceId: row?.id ?? evt.providerSubscriptionId,
    after: { provider: evt.provider, providerSubscriptionId: evt.providerSubscriptionId, cancelledAt: evt.cancelledAt },
  })

  if (before && before.status !== 'cancelled' && before.userId) {
    const tier = before.tierId
      ? await db.query.membershipTiers.findFirst({ where: and(eq(membershipTiers.id, before.tierId), eq(membershipTiers.siteId, siteId)), columns: { name: true } })
      : null
    await notifyMembershipChange(event, siteId, before.userId, 'cancelled', tier?.name)
  }
}
