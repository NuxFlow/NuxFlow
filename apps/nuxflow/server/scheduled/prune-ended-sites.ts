import { getFallbackEnv } from '../utils/cf-env'
import { eq, isNotNull } from 'drizzle-orm'
import { hostingSubscriptions, sites } from '@nuxflow/db/schema'
import { useDb } from '../utils/db'
import { createSystemEvent } from '../utils/system-event'
import { isMemberPool } from '../utils/control-plane'
import { hostingEndedRetentionDays, isHostingPlatform } from '../utils/hosting-platform'
import { ENDED_SUBSCRIPTION_STATUSES } from '../utils/hosting-hold'
import { computeScheduledDeletionAt } from '../utils/hosting-customers'
import { findSite } from '../utils/pool-sites'
import { deleteSiteFromControlPlane } from '../utils/site-deletion-control-plane'
import { syncSiteDirectory } from '../utils/site-directory'
import { notifySiteRole } from '../utils/notify'
import { errorMessage } from '../utils/errors'

/** Cap per nightly run so a large batch of expiring sites stays well inside Worker subrequest limits. */
const MAX_DELETED_PER_RUN = 10

export interface PruneEndedSitesResult {
  skipped?: string
  checked: number
  deleted: string[]
  failed: Array<{ siteId: string; domain: string; error: string }>
}

/**
 * Nightly: deletes hosted customer sites whose subscription has been in an ended status
 * (`canceled`, `unpaid`, `paused`, `incomplete_expired`) past both its paid period and the
 * operator's configured `endedSiteRetentionDays` window (Super Admin → Platform).
 *
 * Safe by default: does nothing when retention is unset, hosting is off, or on a member pool.
 * Never deletes the primary site, sites with another active/trialing/past-due subscription,
 * or sites currently mid-move.
 */
export const pruneEndedSites = async (now = new Date()): Promise<PruneEndedSitesResult> => {
  if (isMemberPool()) return { skipped: 'member pool', checked: 0, deleted: [], failed: [] }
  const db = useDb()
  if (!(await isHostingPlatform(db))) return { skipped: 'hosting off', checked: 0, deleted: [], failed: [] }
  const retentionDays = await hostingEndedRetentionDays(db)
  if (!retentionDays) return { skipped: 'retention disabled', checked: 0, deleted: [], failed: [] }

  const primary = await db.query.sites.findFirst({ where: eq(sites.isPrimary, true), columns: { id: true, domain: true } })
  if (!primary) return { skipped: 'no primary site', checked: 0, deleted: [], failed: [] }

  const allWithSites = await db.select({
    id: hostingSubscriptions.id,
    hostedSiteId: hostingSubscriptions.hostedSiteId,
    status: hostingSubscriptions.status,
    updatedAt: hostingSubscriptions.updatedAt,
    currentPeriodEnd: hostingSubscriptions.currentPeriodEnd,
  })
    .from(hostingSubscriptions)
    .where(isNotNull(hostingSubscriptions.hostedSiteId))

  const liveSiteIds = new Set<string>()
  for (const row of allWithSites) {
    if (row.hostedSiteId && (row.status === 'active' || row.status === 'trialing' || row.status === 'past_due')) {
      liveSiteIds.add(row.hostedSiteId)
    }
  }

  const endedStatuses = new Set(ENDED_SUBSCRIPTION_STATUSES)
  const nowMs = now.getTime()
  const dueSiteIds = new Set<string>()

  for (const row of allWithSites) {
    const siteId = row.hostedSiteId
    if (!siteId || siteId === primary.id || liveSiteIds.has(siteId)) continue
    if (!endedStatuses.has(row.status)) continue
    const scheduledAt = computeScheduledDeletionAt(row, retentionDays)
    if (scheduledAt && Date.parse(scheduledAt) <= nowMs) {
      dueSiteIds.add(siteId)
    }
  }

  if (!dueSiteIds.size) return { checked: allWithSites.length, deleted: [], failed: [] }

  const event = createSystemEvent({ env: getFallbackEnv(), siteId: primary.id, host: primary.domain })
  const deleted: string[] = []
  const failed: Array<{ siteId: string; domain: string; error: string }> = []

  for (const siteId of dueSiteIds) {
    if (deleted.length + failed.length >= MAX_DELETED_PER_RUN) break
    let site: Awaited<ReturnType<typeof findSite>>
    try {
      site = await findSite(event, siteId)
    }
    catch (err) {
      failed.push({ siteId, domain: siteId, error: errorMessage(err, String(err)) })
      continue
    }
    if (!site) continue
    try {
      await deleteSiteFromControlPlane(event, siteId, null, { skipSync: true })
      deleted.push(site.domain)
    }
    catch (err) {
      const msg = errorMessage(err, String(err))
      console.error('[prune-ended-sites] Failed to delete site:', siteId, site.domain, msg)
      failed.push({ siteId, domain: site.domain, error: msg })
    }
  }

  if (deleted.length) {
    await syncSiteDirectory(event).catch(err => console.error('[prune-ended-sites] Directory sync failed:', err))
  }

  if (deleted.length || failed.length) {
    const parts: string[] = []
    if (deleted.length) {
      parts.push(`Automatically deleted ${deleted.length} ended ${deleted.length === 1 ? 'site' : 'sites'} past the ${retentionDays}-day retention window: ${deleted.join(', ')}.`)
    }
    if (failed.length) {
      parts.push(`Could not delete ${failed.length} ${failed.length === 1 ? 'site' : 'sites'}: ${failed.map(f => `${f.domain} (${f.error})`).join('; ')}.`)
    }
    await notifySiteRole(event, {
      siteId: primary.id,
      minRole: 'super_admin',
      type: 'system.hosting',
      title: deleted.length ? `Ended-site cleanup: ${deleted.length} deleted` : 'Ended-site cleanup had errors',
      body: parts.join(' '),
      pushUrl: '/admin/super/customers',
      actionLabel: 'Open Customers',
      sendEmailNotification: true,
    }).catch(err => console.error('[prune-ended-sites] Operator notification failed:', err))
  }

  return { checked: allWithSites.length, deleted, failed }
}
