import { useRuntimeConfig } from 'nitropack/runtime'
import { getFallbackEnv } from '../utils/cf-env'
import { useDb } from '../utils/db'
import { contentItems, notifications, siteSettings, sites } from '@nuxflow/db/schema'
import { and, eq, isNotNull, lt, notInArray, or, sql } from 'drizzle-orm'
import { sendNotification } from '../utils/notify'
import { createSystemEvent } from '../utils/system-event'

export const STALE_CONTENT_DAYS_KEY = 'content.stale_days'
export const MIN_STALE_CONTENT_DAYS = 30
export const MAX_STALE_CONTENT_DAYS = 3650

// Bounds how many stale items get flagged per run — same reasoning as
// MAX_OVERFLOW_ITEMS_PER_RUN in prune-old-data.ts (D1's per-invocation query ceiling).
// Re-triggerable: anything left over this run is still stale and gets caught next time.
const MAX_ITEMS_PER_RUN = 50

// How long after a "this may need a refresh" notification before the same item can be
// flagged again — without this, an author who ignores the notification would get a fresh
// one every single day this task runs, for as long as the item stays unedited.
const RENOTIFY_COOLDOWN_DAYS = 30

/**
 * Flags published content that hasn't been touched in a long time — an in-app notification
 * to the item's author, not an automated action on the content itself (no auto-unpublish,
 * no auto-edit). There's no dedicated "last flagged" column on content_items for this (see
 * CLAUDE.md's extensive caution around schema migrations on this table before adding one
 * speculatively) — instead this reuses the notifications table itself as the "already
 * notified" record: a recent `type = 'stale_content'` notification naming the same
 * `data.contentItemId` means skip it this run.
 */
export const scanStaleContent = async () => {
  const db = useDb()
  const config = useRuntimeConfig()
  const defaultStaleDays = Math.max(MIN_STALE_CONTENT_DAYS, Number(config.staleContentDays) || 180)

  // Per-site override from Admin → Settings → General (`content.stale_days`): 0 disables
  // stale-content reminders for that site; 30–3650 overrides the global default.
  const siteOverrides = await db.select({ siteId: siteSettings.siteId, value: siteSettings.value })
    .from(siteSettings)
    .where(eq(siteSettings.key, STALE_CONTENT_DAYS_KEY))
  const staleDaysBySite = new Map<string, number>()
  let minThreshold = defaultStaleDays
  for (const row of siteOverrides) {
    const n = Number(row.value)
    if (n === 0) {
      staleDaysBySite.set(row.siteId, 0)
    } else if (Number.isInteger(n) && n >= MIN_STALE_CONTENT_DAYS && n <= MAX_STALE_CONTENT_DAYS) {
      staleDaysBySite.set(row.siteId, n)
      if (n < minThreshold) minThreshold = n
    }
  }

  const nowMs = Date.now()
  const earliestCutoff = new Date(nowMs - minThreshold * 86_400_000).toISOString().replace('T', ' ').slice(0, 19)
  const cooldownCutoff = new Date(nowMs - RENOTIFY_COOLDOWN_DAYS * 86_400_000).toISOString().replace('T', ' ').slice(0, 19)

  // Fetch recently notified items FIRST so we can exclude them in SQL and never let the
  // same 50 notified items occupy the LIMIT 50 window for 30 days.
  const recentlyNotified = await db.query.notifications.findMany({
    where: and(
      eq(notifications.type, 'stale_content'),
      sql`datetime(${notifications.createdAt}) > datetime(${cooldownCutoff})`,
    ),
    columns: { data: true },
  })
  const alreadyNotifiedIds = [
    ...new Set(
      recentlyNotified
        .map(n => (n.data as { contentItemId?: string } | null)?.contentItemId)
        .filter((id): id is string => Boolean(id)),
    ),
  ]

  const disabledSiteIds = [...staleDaysBySite.entries()]
    .filter(([, days]) => days === 0)
    .map(([siteId]) => siteId)
  const closedSubquery = db.select({ id: sites.id }).from(sites).where(or(eq(sites.status, 'suspended'), isNotNull(sites.moveState)))

  const candidateItems = await db.query.contentItems.findMany({
    where: and(
      eq(contentItems.status, 'published'),
      lt(contentItems.updatedAt, earliestCutoff),
      isNotNull(contentItems.authorId),
      notInArray(contentItems.siteId, closedSubquery),
      disabledSiteIds.length && disabledSiteIds.length <= 90 ? notInArray(contentItems.siteId, disabledSiteIds) : undefined,
      alreadyNotifiedIds.length && alreadyNotifiedIds.length <= 90 ? notInArray(contentItems.id, alreadyNotifiedIds) : undefined,
    ),
    columns: { id: true, siteId: true, authorId: true, title: true, slug: true, updatedAt: true },
    limit: MAX_ITEMS_PER_RUN * 2,
  })

  const alreadyNotifiedSet = new Set(alreadyNotifiedIds)
  const staleItems = candidateItems
    .map(item => ({ item, staleDays: staleDaysBySite.get(item.siteId) ?? defaultStaleDays }))
    .filter(({ item, staleDays }) => {
      if (staleDays <= 0) return false
      const siteCutoff = new Date(nowMs - staleDays * 86_400_000).toISOString().replace('T', ' ').slice(0, 19)
      return item.updatedAt < siteCutoff
    })

  if (!staleItems.length) return { flagged: 0, notified: 0 }

  // authorId is nullable (author account may have been deleted since — see users.ts's
  // ON DELETE SET NULL) — nothing to notify in that case.
  const toNotify = staleItems.filter(({ item }) => item.authorId && !alreadyNotifiedSet.has(item.id)).slice(0, MAX_ITEMS_PER_RUN)
  if (!toNotify.length) return { flagged: staleItems.length, notified: 0 }

  // Through sendNotification, so the author's email/push preferences for this type apply and
  // the bell links to the item. Tasks have no request: each site gets a system event.
  const env = getFallbackEnv()
  for (const { item, staleDays } of toNotify) {
    await sendNotification({
      siteId: item.siteId,
      userId: item.authorId!,
      type: 'stale_content',
      title: 'Content may need a refresh',
      body: `"${item.title}" hasn't been updated in over ${staleDays} days. Consider reviewing it for accuracy.`,
      data: { contentItemId: item.id, slug: item.slug },
      pushUrl: `/admin/content/${item.id}`,
      actionLabel: 'Review it',
    }, createSystemEvent({ env, siteId: item.siteId })).catch(err => console.error('[stale-content] Notification failed for', item.id, err))
  }

  return { flagged: staleItems.length, notified: toNotify.length }
}
