import { defineEventHandler } from 'h3'
import { subscriptions, membershipTiers } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { useDb } from '../../../utils/db'
import { requireSiteId } from '../../../utils/site-context'
import type { AccountMembership, TierSummary } from '../../../../shared/lib/membership-types'

export default defineEventHandler(async (event): Promise<AccountMembership> => {
  const session = await requireSession(event)
  const siteId = requireSiteId(event)
  const userId = session.user.id as string
  const db = useDb(event)

  const sub = await db.query.subscriptions.findFirst({
    where: and(
      eq(subscriptions.userId, userId),
      eq(subscriptions.siteId, siteId),
    ),
    orderBy: (s, { desc }) => [desc(s.createdAt)],
  })

  if (!sub) return { subscription: null, tier: null }

  const tier: TierSummary | null | undefined = sub.tierId
    ? await db.query.membershipTiers.findFirst({
        where: and(eq(membershipTiers.id, sub.tierId), eq(membershipTiers.siteId, siteId)),
        columns: { id: true, name: true, price: true, currency: true, interval: true, features: true },
      })
    : null

  return {
    subscription: {
      id: sub.id,
      status: sub.status,
      provider: sub.provider,
      currentPeriodEnd: sub.currentPeriodEnd,
      cancelledAt: sub.cancelledAt,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      // Free-tier rows have no real provider or billing period behind them (see
      // checkout.post.ts's free-tier branch) — the frontend needs this to show accurate
      // cancellation copy ("ends immediately" vs. "keeps access until period end"),
      // since `provider` alone can't tell a free row apart from a real Stripe one.
      // `free_once_` rows are paid one-time tiers (booking-webhooks.ts), not free ones.
      isFree: sub.providerSubscriptionId.startsWith('free_') && !sub.providerSubscriptionId.startsWith('free_once_'),
      oneTime: sub.providerSubscriptionId.startsWith('free_once_'),
    },
    // A tier deleted since: null, not left out of the JSON.
    tier: tier ?? null,
  }
})
