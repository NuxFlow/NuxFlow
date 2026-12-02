import type { H3Event } from 'h3'
import { asc, desc, eq, inArray } from 'drizzle-orm'
import { hostingPlans, hostingSubscriptions, userSiteRoles, users } from '@nuxflow/db/schema'
import { useDb, type Db } from './db'
import { listAllSites } from './pool-sites'
import { ENDED_SUBSCRIPTION_STATUSES } from './hosting-hold'
import { hostingEndedRetentionDays } from './hosting-platform'
import { toMinorUnits } from '../../shared/lib/money'
import { chunk } from '../../shared/lib/array'
import { IN_LIST_CHUNK } from './db-helpers'
import type { SiteBillingSummary, SiteListing, SiteOwnerSummary } from '../../shared/lib/admin-site-types'
import type { AdminCustomersResponse, CustomerSubscriptionRow, CustomersSummary } from '../../shared/lib/super-admin-types'

const ENDED_STATUS_SET = new Set(ENDED_SUBSCRIPTION_STATUSES)
const ABANDONED_STATUS_SET = new Set(['checkout', 'incomplete', 'incomplete_expired'])
const DAY_MS = 86_400_000

/** Parses a SQLite datetime ('YYYY-MM-DD HH:MM:SS') or ISO timestamp to epoch ms, or null. */
export function parseDbTimestamp(value: string | null | undefined): number | null {
  if (!value) return null
  const normalized = value.includes('T') ? value : `${value.replace(' ', 'T')}Z`
  const ms = Date.parse(normalized)
  return Number.isNaN(ms) ? null : ms
}

/**
 * Computes when an ended hosted site is eligible for automatic deletion under the retention
 * policy, or null if it is not scheduled for deletion.
 *
 * The retention clock starts from the later of `updatedAt` (when the subscription entered an
 * ended status) and `currentPeriodEnd` (so a site is never deleted while its paid period is
 * still running).
 */
export function computeScheduledDeletionAt(
  sub: { status: string; endedAt?: string | null; updatedAt: string; currentPeriodEnd: string | null },
  retentionDays: number | null,
): string | null {
  if (!retentionDays || !ENDED_STATUS_SET.has(sub.status)) return null
  const anchorStr = sub.endedAt ?? sub.updatedAt
  const updatedMs = parseDbTimestamp(anchorStr)
  if (updatedMs === null) return null
  const periodEndMs = parseDbTimestamp(sub.currentPeriodEnd)
  const anchorMs = periodEndMs !== null && periodEndMs > updatedMs ? periodEndMs : updatedMs
  return new Date(anchorMs + retentionDays * DAY_MS).toISOString()
}

/** Monthly recurring revenue in major units for a single subscription row (0 if not active). */
export function subscriptionMonthlyRevenue(
  status: string,
  interval: 'month' | 'year',
  plan: { priceMonthly: number | null; priceYearly: number | null; currency?: string } | null,
  sub?: {
    unitAmountMinor?: number | null
    currency?: string | null
    discountPercent?: number | null
    discountAmountMinor?: number | null
  } | null,
): number {
  if (status !== 'active') return 0
  if (sub?.unitAmountMinor != null) {
    let netMinor = sub.unitAmountMinor
    if (sub.discountPercent != null && sub.discountPercent > 0) {
      netMinor = Math.round(netMinor * (1 - sub.discountPercent / 100))
    }
    else if (sub.discountAmountMinor != null && sub.discountAmountMinor > 0) {
      netMinor = Math.max(0, netMinor - sub.discountAmountMinor)
    }
    const monthlyMinor = interval === 'year' ? netMinor / 12 : netMinor
    // Convert minor units to major units (assume 2-decimal default; 0-decimal currencies like JPY handled cleanly via toMinorUnits ratio).
    const cur = (sub.currency || plan?.currency || 'gbp').toLowerCase()
    const scale = toMinorUnits(1, cur) || 100
    return Math.round((monthlyMinor / scale) * 100) / 100
  }
  if (!plan) return 0
  if (interval === 'year') {
    if (plan.priceYearly != null && plan.priceYearly > 0) return Math.round((plan.priceYearly / 12) * 100) / 100
    return 0
  }
  if (plan.priceMonthly != null && plan.priceMonthly > 0) return Math.round(plan.priceMonthly * 100) / 100
  return 0
}

/**
 * Enriches Super Admin → Sites rows with each site's owner and latest hosting subscription.
 * Works for both control-plane and member-pool sites: `hosting_subscriptions` and `users`
 * always live on the control plane, while local non-hosted sites fall back to their earliest
 * admin or super_admin role.
 */
export async function attachSiteOwnersAndBilling(db: Db, siteList: SiteListing[]): Promise<SiteListing[]> {
  if (!siteList.length) return siteList

  const siteIds = siteList.map(s => s.id)
  const subBySite = new Map<string, { owner: SiteOwnerSummary | null; billing: SiteBillingSummary }>()

  for (const ids of chunk(siteIds, IN_LIST_CHUNK)) {
    const rows = await db.select({
      sub: hostingSubscriptions,
      owner: { id: users.id, name: users.name, email: users.email },
    })
      .from(hostingSubscriptions)
      .leftJoin(users, eq(users.id, hostingSubscriptions.ownerUserId))
      .where(inArray(hostingSubscriptions.hostedSiteId, ids))
      .orderBy(desc(hostingSubscriptions.createdAt))

    for (const { sub, owner } of rows) {
      if (!sub.hostedSiteId || subBySite.has(sub.hostedSiteId)) continue
      subBySite.set(sub.hostedSiteId, {
        owner: owner?.id ? { userId: owner.id, name: owner.name, email: owner.email } : null,
        billing: {
          subscriptionId: sub.id,
          status: sub.status,
          interval: sub.interval,
          currentPeriodEnd: sub.currentPeriodEnd,
          cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
          pastDueSince: sub.pastDueSince,
          pausedForNonPayment: sub.pausedForNonPayment,
        },
      })
    }
  }

  // Fallback owner for local sites without a hosting subscription (manual / primary sites).
  const missingOwnerLocalIds = siteList
    .filter(s => !s.poolId && !subBySite.get(s.id)?.owner)
    .map(s => s.id)
  const roleOwnerBySite = new Map<string, SiteOwnerSummary>()

  for (const ids of chunk(missingOwnerLocalIds, IN_LIST_CHUNK)) {
    const roleRows = await db.select({
      siteId: userSiteRoles.siteId,
      role: userSiteRoles.role,
      userId: users.id,
      name: users.name,
      email: users.email,
    })
      .from(userSiteRoles)
      .innerJoin(users, eq(users.id, userSiteRoles.userId))
      .where(inArray(userSiteRoles.siteId, ids))
      .orderBy(asc(userSiteRoles.createdAt))

    for (const r of roleRows) {
      if (r.role !== 'admin' && r.role !== 'super_admin') continue
      const existing = roleOwnerBySite.get(r.siteId)
      // Prefer 'admin' over 'super_admin' for tenant sites if both exist, otherwise keep earliest.
      if (!existing || (r.role === 'admin' && existing.userId !== r.userId)) {
        roleOwnerBySite.set(r.siteId, { userId: r.userId, name: r.name, email: r.email })
      }
    }
  }

  return siteList.map((site) => {
    const subInfo = subBySite.get(site.id)
    return {
      ...site,
      owner: subInfo?.owner ?? roleOwnerBySite.get(site.id) ?? null,
      billing: subInfo?.billing ?? null,
    }
  })
}

/**
 * Super Admin → Customers report: every hosting subscription row joined with its owner,
 * plan, and live site (control plane or member pool), plus summary KPIs and MRR.
 */
export async function buildAdminCustomersReport(event: H3Event): Promise<AdminCustomersResponse> {
  const db = useDb(event)
  const [rows, { sites: allSites, unreachablePools }, retentionDays] = await Promise.all([
    db.select({
      sub: hostingSubscriptions,
      owner: { id: users.id, name: users.name, email: users.email, banned: users.banned },
      plan: {
        id: hostingPlans.id,
        name: hostingPlans.name,
        currency: hostingPlans.currency,
        priceMonthly: hostingPlans.priceMonthly,
        priceYearly: hostingPlans.priceYearly,
        stripePriceMonthlyId: hostingPlans.stripePriceMonthlyId,
        stripePriceYearlyId: hostingPlans.stripePriceYearlyId,
      },
    })
      .from(hostingSubscriptions)
      .leftJoin(users, eq(users.id, hostingSubscriptions.ownerUserId))
      .leftJoin(hostingPlans, eq(hostingPlans.id, hostingSubscriptions.planId))
      .orderBy(desc(hostingSubscriptions.createdAt)),
    listAllSites(event),
    hostingEndedRetentionDays(db),
  ])

  const siteById = new Map(allSites.map(s => [s.id, s]))
  const customerIds = new Set<string>()
  const mrrByCurrency: Record<string, number> = {}
  let activeCount = 0
  let trialingCount = 0
  let pastDueCount = 0
  let pausedOrEndedCount = 0
  let abandonedCheckoutCount = 0

  // Track sites that have another live subscription so we don't show a scheduled deletion date on an old canceled row.
  const liveSiteIds = new Set<string>()
  for (const { sub } of rows) {
    if (sub.hostedSiteId && (sub.status === 'active' || sub.status === 'trialing' || sub.status === 'past_due')) {
      liveSiteIds.add(sub.hostedSiteId)
    }
  }

  const subscriptions: CustomerSubscriptionRow[] = rows.map(({ sub, owner, plan }) => {
    customerIds.add(sub.ownerUserId)
    const siteRow = sub.hostedSiteId ? siteById.get(sub.hostedSiteId) ?? null : null
    const abandonedCheckout = !sub.hostedSiteId && ABANDONED_STATUS_SET.has(sub.status)
    const planInfo = plan?.id ? plan : null
    const monthlyRevenue = subscriptionMonthlyRevenue(sub.status, sub.interval, planInfo, sub)
    const currentListMajor = planInfo ? (sub.interval === 'year' ? planInfo.priceYearly : planInfo.priceMonthly) : null
    const currentListCur = (planInfo?.currency || 'gbp').toLowerCase()
    const listAmountMinor = currentListMajor != null ? toMinorUnits(currentListMajor, currentListCur) : null
    const currentStripePriceId = planInfo ? (sub.interval === 'year' ? planInfo.stripePriceYearlyId : planInfo.stripePriceMonthlyId) : null
    const isLegacyPrice = Boolean(
      sub.status === 'active'
      && sub.stripePriceId
      && currentStripePriceId
      && sub.stripePriceId !== currentStripePriceId,
    )

    if (sub.status === 'active') {
      activeCount++
      if (monthlyRevenue > 0) {
        const cur = (sub.currency || planInfo?.currency || 'gbp').toUpperCase()
        mrrByCurrency[cur] = Math.round(((mrrByCurrency[cur] ?? 0) + monthlyRevenue) * 100) / 100
      }
    }
    else if (sub.status === 'trialing') {
      trialingCount++
    }
    else if (sub.status === 'past_due') {
      pastDueCount++
    }
    else if (abandonedCheckout) {
      abandonedCheckoutCount++
    }
    else if (ENDED_STATUS_SET.has(sub.status) || sub.pausedForNonPayment) {
      pausedOrEndedCount++
    }

    const eligibleForRetention = !!siteRow && !siteRow.isPrimary && !liveSiteIds.has(siteRow.id)
    const scheduledDeletionAt = eligibleForRetention
      ? computeScheduledDeletionAt(sub, retentionDays)
      : null

    return {
      id: sub.id,
      owner: owner?.id ? { id: owner.id, name: owner.name, email: owner.email, banned: Boolean(owner.banned) } : null,
      site: siteRow
        ? { id: siteRow.id, name: siteRow.name, domain: siteRow.domain, status: siteRow.status, poolId: siteRow.poolId }
        : null,
      requestedSiteName: sub.requestedSiteName,
      requestedSubdomain: sub.requestedSubdomain,
      plan: planInfo ? { id: planInfo.id, name: planInfo.name, currency: planInfo.currency, priceMonthly: planInfo.priceMonthly, priceYearly: planInfo.priceYearly } : null,
      interval: sub.interval,
      monthlyRevenue,
      stripePriceId: sub.stripePriceId ?? null,
      billedAmountMinor: sub.unitAmountMinor ?? listAmountMinor,
      billedCurrency: sub.currency ?? planInfo?.currency ?? null,
      listAmountMinor,
      isLegacyPrice,
      discountPercent: sub.discountPercent ?? null,
      discountAmountMinor: sub.discountAmountMinor ?? null,
      discountCode: sub.discountCode ?? null,
      discountEndsAt: sub.discountEndsAt ?? null,
      endedAt: sub.endedAt ?? null,
      status: sub.status,
      stripeCustomerId: sub.stripeCustomerId,
      stripeSubscriptionId: sub.stripeSubscriptionId,
      currentPeriodEnd: sub.currentPeriodEnd,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      pastDueSince: sub.pastDueSince,
      pausedForNonPayment: sub.pausedForNonPayment,
      abandonedCheckout,
      scheduledDeletionAt,
      createdAt: sub.createdAt,
      updatedAt: sub.updatedAt,
    }
  })

  const summary: CustomersSummary = {
    totalCustomers: customerIds.size,
    activeCount,
    trialingCount,
    pastDueCount,
    pausedOrEndedCount,
    abandonedCheckoutCount,
    mrrByCurrency,
  }

  return {
    summary,
    subscriptions,
    endedSiteRetentionDays: retentionDays,
    unreachablePools,
  }
}
