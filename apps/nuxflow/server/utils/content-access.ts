import type { H3Event } from 'h3'
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { membershipTiers, subscriptions } from '@nuxflow/db/schema'
import { useDb } from './db'
import type { TierSummary } from '../../shared/lib/membership-types'
import { tierCovers } from '../../shared/lib/membership-types'
import { hasValidUnlock, isSiteStaff } from './page-password'
import { hasApiKeyScope } from './permissions'

/**
 * The public access gate for one content item's `visibility` (+ `settings.access` for
 * members-only items): null when the caller may see it, otherwise why not and which tiers
 * would unlock it. Used by the public page API (which answers a block with 402 and the
 * paywall) and by anything else that exposes an item's content or discussion publicly,
 * such as its comments — so a members-only page's comments are gated exactly like the page.
 */
export async function checkContentAccess(
  event: H3Event,
  page: { id?: string; sourceItemId?: string | null; visibility: string; settings: Record<string, unknown> | null | undefined },
  siteId: string,
) {
  const visibility = page.visibility ?? 'public'
  if (visibility === 'public') return null

  // private pages are never accessible via public API
  if (visibility === 'private') return { blocked: true, reason: 'private' as const, requiredTier: null, tiers: [] }

  // password-protected (client galleries): the visitor's unlock cookie, or signed-in staff.
  // Fails closed when the caller didn't pass the item's id.
  if (visibility === 'password') {
    if (page.id && await hasValidUnlock(event, siteId, { id: page.id, sourceItemId: page.sourceItemId, settings: page.settings })) return null
    if (await isSiteStaff(event, siteId)) return null
    return { blocked: true, reason: 'password' as const, requiredTier: null, tiers: [] }
  }

  // members-only: check active subscription
  if (visibility === 'members') {
    const access = (page.settings as { access?: string } | null)?.access ?? 'members'
    if (access === 'public') return null

    const requiredTierId = access.startsWith('tier:') ? access.slice(5) : null

    const session = await getAuthSession(event).catch(() => null)
    const apiKeyUserId = event.context.apiKeyUserId && hasApiKeyScope(event, 'read:content')
      ? event.context.apiKeyUserId
      : undefined
    const userId = (session?.user?.id as string | undefined) ?? apiKeyUserId

    if (!userId) {
      const tiers = await fetchTiers(event, siteId)
      return { blocked: true, reason: 'members' as const, requiredTier: requiredTierId, tiers }
    }

    // The site's own team sees members-only pages without a subscription, as they do
    // password-protected ones.
    if (await isSiteStaff(event, siteId)) return null

    const db = useDb(event)

    // `status` alone is only as fresh as the last webhook delivery — a failed card during
    // dunning, or a delayed/dropped webhook, would otherwise leave `status: 'active'`
    // (and therefore full access) indefinitely. currentPeriodEnd is already stored on
    // every subscription row (webhook-sync.ts, checkout.post.ts's free-tier path included)
    // and needs no extra network call, so require it to still be in the future too —
    // access fails closed when the webhook stream stalls, rather than staying open until
    // one eventually arrives. `isNull` covers legacy/free rows with no period recorded.
    // 'trialing' must grant access too — otherwise a user actively paying for (or in) a
    // trial period is denied the exact content the trial exists to let them evaluate.
    const activeSubs = await db.query.subscriptions.findMany({
      where: and(
        eq(subscriptions.userId, userId),
        eq(subscriptions.siteId, siteId),
        inArray(subscriptions.status, ['active', 'trialing']),
        or(isNull(subscriptions.currentPeriodEnd), sql`datetime(${subscriptions.currentPeriodEnd}) > datetime('now')`),
      ),
    })

    if (!activeSubs.length) {
      const tiers = await fetchTiers(event, siteId)
      return { blocked: true, reason: 'members' as const, requiredTier: requiredTierId, tiers }
    }

    if (requiredTierId) {
      const directMatch = activeSubs.some(s => s.tierId === requiredTierId)
      if (!directMatch) {
        const covered = await anyTierIncludes(event, siteId, activeSubs.map(s => s.tierId).filter((id): id is string => Boolean(id)), requiredTierId)
        if (!covered) {
          const tiers = await fetchTiers(event, siteId)
          return { blocked: true, reason: 'tier' as const, requiredTier: requiredTierId, tiers }
        }
      }
    }
    return null
  }

  // Fail closed on any unrecognised visibility value.
  return { blocked: true, reason: 'private' as const, requiredTier: null, tiers: [] }
}

/**
 * Tiers are a ladder: a member on a dearer recurring tier (in the same currency) also gets
 * pages set for a cheaper recurring one, so upgrading never loses access.
 */
async function anyTierIncludes(event: H3Event, siteId: string, heldTierIds: string[], requiredTierId: string): Promise<boolean> {
  if (!heldTierIds.length) return false
  const rows = await useDb(event).query.membershipTiers.findMany({
    where: and(eq(membershipTiers.siteId, siteId), inArray(membershipTiers.id, [...new Set([...heldTierIds, requiredTierId])])),
    columns: { id: true, price: true, interval: true, currency: true },
  })
  const required = rows.find(r => r.id === requiredTierId)
  if (!required) return false
  return rows.some(r => heldTierIds.includes(r.id) && tierCovers(r, required))
}

// Only tiers still on sale: an archived tier refuses checkout.
async function fetchTiers(event: H3Event, siteId: string): Promise<TierSummary[]> {
  const db = useDb(event)
  const rows = await db.query.membershipTiers.findMany({
    where: and(eq(membershipTiers.siteId, siteId), eq(membershipTiers.isActive, true)),
    orderBy: (t, { asc }) => [asc(t.price)],
    columns: { id: true, name: true, price: true, currency: true, interval: true, features: true },
  })
  return rows
}
