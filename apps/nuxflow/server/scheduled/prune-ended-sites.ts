import { getFallbackEnv } from '../utils/cf-env'
import { eq, isNotNull } from 'drizzle-orm'
import { hostingSubscriptions, sites, users } from '@nuxflow/db/schema'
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
import { sendTemplatedEmail } from '../utils/email-template'
import { accountsUrl, isCentralAuth } from '../utils/accounts-origin'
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
    ownerUserId: hostingSubscriptions.ownerUserId,
    hostedSiteId: hostingSubscriptions.hostedSiteId,
    requestedSiteName: hostingSubscriptions.requestedSiteName,
    status: hostingSubscriptions.status,
    endedAt: hostingSubscriptions.endedAt,
    deletionWarnedStage: hostingSubscriptions.deletionWarnedStage,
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
  const event = createSystemEvent({ env: getFallbackEnv(), siteId: primary.id, host: primary.domain })
  const DAY_MS = 86_400_000
  const ownerBySite = new Map<string, { email: string; name: string }>()

  for (const row of allWithSites) {
    const siteId = row.hostedSiteId
    if (!siteId || siteId === primary.id || liveSiteIds.has(siteId)) continue
    if (!endedStatuses.has(row.status)) continue
    const scheduledAt = computeScheduledDeletionAt(row, retentionDays)
    if (!scheduledAt) continue
    const scheduledMs = Date.parse(scheduledAt)
    if (scheduledMs <= nowMs) {
      dueSiteIds.add(siteId)
      continue
    }
    const msLeft = scheduledMs - nowMs
    const nextStage = msLeft <= DAY_MS ? 2 : msLeft <= 7 * DAY_MS ? 1 : 0
    if (nextStage > row.deletionWarnedStage) {
      const owner = await db.query.users.findFirst({ where: eq(users.id, row.ownerUserId), columns: { email: true } })
      if (owner) {
        const site = await findSite(event, siteId).catch(() => null)
        const label = site ? `${site.name} (${site.domain})` : row.requestedSiteName
        const deleteDate = new Date(scheduledMs).toLocaleDateString('en-GB', { dateStyle: 'medium' })
        await sendTemplatedEmail(event, {
          to: owner.email,
          subject: nextStage === 2
            ? `Final notice: ${site?.name ?? row.requestedSiteName} will be deleted within 24 hours`
            : `Reminder: ${site?.name ?? row.requestedSiteName} will be deleted on ${deleteDate}`,
          category: 'billing',
          template: {
            heading: nextStage === 2 ? 'Your ended site will be deleted tomorrow' : 'Your ended site is scheduled for deletion',
            paragraphs: [
              `Your hosting subscription for ${label} has ended, and the site is scheduled to be permanently deleted on ${deleteDate}.`,
              'Restart your plan or sign in to download a backup from Admin → Administration → Import & backup before then.',
            ],
            action: { label: 'Go to My hosting', url: isCentralAuth() ? accountsUrl('/account/hosting') : '/account/hosting' },
          },
        }).catch(err => console.error('[prune-ended-sites] Pre-deletion warning email failed:', siteId, err))
      }
      await db.update(hostingSubscriptions).set({ deletionWarnedStage: nextStage }).where(eq(hostingSubscriptions.id, row.id))
    }
  }

  if (!dueSiteIds.size) return { checked: allWithSites.length, deleted: [], failed: [] }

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
    const subRow = allWithSites.find(r => r.hostedSiteId === siteId)
    const owner = subRow ? await db.query.users.findFirst({ where: eq(users.id, subRow.ownerUserId), columns: { email: true } }) : null
    if (owner) ownerBySite.set(siteId, { email: owner.email, name: site.name })
    try {
      await deleteSiteFromControlPlane(event, siteId, null, { skipSync: true })
      deleted.push(site.domain)
      if (owner) {
        await sendTemplatedEmail(event, {
          to: owner.email,
          subject: `${site.name} has been removed`,
          category: 'billing',
          template: {
            heading: 'Your ended site was removed',
            paragraphs: [
              `The ${retentionDays}-day retention window for ${site.name} (${site.domain}) has ended, so the site and its data have been permanently deleted.`,
              'You can still view your past invoices or start a new site anytime from My hosting.',
            ],
            action: { label: 'Go to My hosting', url: isCentralAuth() ? accountsUrl('/account/hosting') : '/account/hosting' },
          },
        }).catch(() => {})
      }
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
