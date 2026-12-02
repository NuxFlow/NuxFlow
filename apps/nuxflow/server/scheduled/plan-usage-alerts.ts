import { getFallbackEnv } from '../utils/cf-env'
import { and, eq, gte, inArray } from 'drizzle-orm'
import { hostingPlans, hostingSubscriptions, notifications, sites, users } from '@nuxflow/db/schema'
import { useDb } from '../utils/db'
import { createSystemEvent } from '../utils/system-event'
import { notifySiteRole } from '../utils/notify'
import { sendTemplatedEmail } from '../utils/email-template'
import { accountsUrl, isCentralAuth } from '../utils/accounts-origin'
import { MONTHLY_METRIC, planMax, type HostingPlan } from '../utils/hosting-plans'
import { isHostingPlatform } from '../utils/hosting-platform'
import { isMemberPool } from '../utils/control-plane'
import { listAllSites } from '../utils/pool-sites'
import { monthlyUsageEverywhere } from '../utils/usage-report'
import { callPool, poolBindings } from '../utils/pools'
import { PLAN_LIMITS } from '../../shared/lib/hosting-plan-limits'
import { getAiDailyCap, platformAiCreditsToday } from '../utils/ai-allowance'
import { utcDay } from '../utils/utc-day'

const THRESHOLDS = [100, 80] as const
// Every monthly limit, plus soft limits on totals (database size) — hard totals refuse the
// action itself and need no notice.
const ALERT_LIMITS = PLAN_LIMITS.filter(l => l.monthly || l.kind === 'soft')
const METRIC: Record<string, string> = { ...MONTHLY_METRIC, database: 'database_bytes' }

function formatAmount(unit: 'bytes' | 'count', n: number): string {
  if (unit === 'count') return n.toLocaleString('en')
  const mb = n / 1024 ** 2
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`
}

/**
 * Hourly: tells the platform operator (super admins of the primary site) — and for hard
 * limits, the site's own admins/owner — when a site (local or in a member pool) reaches
 * 80% or 100% of a monthly limit or soft database-size limit, once per site, limit,
 * threshold and month.
 */
export const sendPlanUsageAlerts = async (now = new Date()) => {
  if (isMemberPool()) return { checked: 0, notified: 0 }
  const db = useDb()
  if (!(await isHostingPlatform(db))) return { checked: 0, notified: 0 }
  const month = utcDay(now).slice(0, 7)
  const monthStart = `${month}-01`

  const primary = await db.query.sites.findFirst({ where: eq(sites.isPrimary, true), columns: { id: true, domain: true } })
  if (!primary) return { checked: 0, notified: 0 }

  const event = createSystemEvent({ env: getFallbackEnv(), siteId: primary.id, host: primary.domain })
  const [capNotified, { sites: allSites }, plans, usageReport, alreadySent] = await Promise.all([
    sendPlatformAiCapAlert(now, primary),
    listAllSites(event),
    db.select().from(hostingPlans),
    monthlyUsageEverywhere(event, month),
    db.select({ data: notifications.data })
      .from(notifications)
      .where(and(eq(notifications.siteId, primary.id), eq(notifications.type, 'system.plan_usage'), gte(notifications.createdAt, monthStart))),
  ])

  const planById = new Map(plans.map(p => [p.id, p]))
  const limited = allSites
    .filter(s => s.hostingPlanId && planById.has(s.hostingPlanId))
    .map(s => ({ site: s, plan: planById.get(s.hostingPlanId!)! }))
  if (!limited.length) return { checked: 0, notified: capNotified }

  const usageBySite = new Map(usageReport.sites.map(u => [u.id, u.usage]))
  const sent = new Set(alreadySent.map((n) => {
    const d = (n.data ?? {}) as Record<string, unknown>
    return `${d.siteId}|${d.limit}|${d.threshold}|${d.month}`
  }))

  const limitedIds = limited.map(l => l.site.id)
  const subOwners = limitedIds.length
    ? await db.select({ siteId: hostingSubscriptions.hostedSiteId, email: users.email })
        .from(hostingSubscriptions)
        .innerJoin(users, eq(users.id, hostingSubscriptions.ownerUserId))
        .where(inArray(hostingSubscriptions.hostedSiteId, limitedIds))
    : []
  const ownerEmailBySite = new Map<string, string>()
  for (const row of subOwners) {
    if (row.siteId && !ownerEmailBySite.has(row.siteId)) ownerEmailBySite.set(row.siteId, row.email)
  }

  let notified = capNotified
  for (const { site, plan } of limited) {
    const siteUsage = usageBySite.get(site.id)
    if (!siteUsage) continue
    for (const limit of ALERT_LIMITS) {
      const max = planMax(plan as HostingPlan, limit.key)
      if (!max) continue
      const metricKey = METRIC[limit.key] as keyof typeof siteUsage
      const value = Number(siteUsage[metricKey] ?? 0)
      const threshold = THRESHOLDS.find(t => value >= (max * t) / 100)
      if (!threshold) continue
      if (sent.has(`${site.id}|${limit.key}|${threshold}|${month}`) || (threshold === 80 && sent.has(`${site.id}|${limit.key}|100|${month}`))) continue

      const pct = Math.round((value / max) * 100)
      const blocked = limit.kind === 'hard' && threshold === 100
      const title = `${site.name}: ${limit.label.toLowerCase()} at ${pct}%`
      const body = (limit.monthly
        ? `${site.name} (${site.domain}) has used ${formatAmount(limit.unit, value)} of ${formatAmount(limit.unit, max)} ${limit.label.toLowerCase()} on the ${plan.name} plan this month.`
        : `${site.name} (${site.domain}) is at ${formatAmount(limit.unit, value)} of the ${formatAmount(limit.unit, max)} ${limit.label.toLowerCase()} on the ${plan.name} plan.`)
        + (blocked ? ' New requests are refused until the 1st.' : limit.kind === 'soft' ? ' Nothing is blocked — this is for you to decide.' : '')

      await notifySiteRole(event, {
        siteId: primary.id,
        minRole: 'super_admin',
        type: 'system.plan_usage',
        title,
        body,
        data: { siteId: site.id, limit: limit.key, threshold, month },
        pushUrl: '/admin/super/usage',
        actionLabel: 'Open Usage',
        sendEmailNotification: true,
      })

      if (limit.kind === 'hard') {
        if (!site.poolId) {
          await notifySiteRole(event, {
            siteId: site.id,
            minRole: 'admin',
            type: 'system.plan_usage',
            title: `${limit.label} at ${pct}%`,
            body,
            data: { siteId: site.id, limit: limit.key, threshold, month },
            pushUrl: '/admin',
            actionLabel: 'View plan',
            sendEmailNotification: true,
          }).catch(() => {})
        }
        else {
          const ownerEmail = ownerEmailBySite.get(site.id)
          if (ownerEmail) {
            await sendTemplatedEmail(event, {
              to: ownerEmail,
              subject: `${site.name}: ${limit.label.toLowerCase()} at ${pct}%`,
              category: 'billing',
              template: {
                heading: `Your ${limit.label.toLowerCase()} usage is at ${pct}%`,
                paragraphs: [
                  body,
                  'You can upgrade your plan anytime under Billing in My hosting.',
                ],
                action: { label: 'Go to My hosting', url: isCentralAuth() ? accountsUrl('/account/hosting') : '/account/hosting' },
              },
            }).catch(() => {})
          }
        }
      }

      sent.add(`${site.id}|${limit.key}|${threshold}|${month}`)
      notified++
    }
  }
  return { checked: limited.length, notified }
}

/**
 * Tells the operator when customer sites together reach 80% or 100% of the platform's
 * daily AI credit cap (ai-allowance.ts) — once per threshold per UTC day.
 */
export const sendPlatformAiCapAlert = async (
  now = new Date(),
  knownPrimary?: { id: string; domain: string } | null,
): Promise<number> => {
  const db = useDb()
  const cap = await getAiDailyCap(db)
  if (!cap) return 0
  const primary = knownPrimary ?? await db.query.sites.findFirst({ where: eq(sites.isPrimary, true), columns: { id: true, domain: true } })
  if (!primary) return 0
  const day = utcDay(now)
  let used = await platformAiCreditsToday(db, primary.id, now)
  const event = createSystemEvent({ env: getFallbackEnv(), siteId: primary.id, host: primary.domain })
  for (const { binding, stub } of poolBindings(event)) {
    try {
      const s = await callPool(stub.status(), binding) as { aiCreditsToday?: number }
      used += Number(s.aiCreditsToday ?? 0)
    } catch { /* Pool unreachable; still check what we know. */ }
  }
  const threshold = THRESHOLDS.find(t => used >= (cap * t) / 100)
  if (!threshold) return 0

  const sentToday = await db.select({ data: notifications.data })
    .from(notifications)
    .where(and(eq(notifications.siteId, primary.id), eq(notifications.type, 'system.plan_usage'), gte(notifications.createdAt, day)))
  const sent = new Set(sentToday.map((n) => {
    const d = (n.data ?? {}) as Record<string, unknown>
    return d.limit === 'platform_ai' ? `${d.threshold}|${d.day}` : ''
  }))
  if (sent.has(`${threshold}|${day}`) || (threshold === 80 && sent.has(`100|${day}`))) return 0

  await notifySiteRole(event, {
    siteId: primary.id,
    minRole: 'super_admin',
    type: 'system.plan_usage',
    title: `Platform AI at ${Math.round((used / cap) * 100)}% of today's cap`,
    body: `Customer sites have used ${used.toLocaleString('en')} of the ${cap.toLocaleString('en')} AI credits allowed today.`
      + (threshold === 100 ? ' Workers AI is paused for them until midnight UTC; sites with their own AI key are unaffected.' : ''),
    data: { limit: 'platform_ai', threshold, day },
    pushUrl: '/admin/super/platform',
    actionLabel: 'Open Platform',
    sendEmailNotification: true,
  })
  return 1
}
