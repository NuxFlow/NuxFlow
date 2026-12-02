import { useDb } from '../utils/db'
import { chatChunks, chatKnowledge, chatMessages, comments, contentItems, contentRevisions, dynamicPlugins, emailMessages, formSubmissions, media, pluginStorage, productVariants, siteInvitations, sites, userSiteRoles } from '@nuxflow/db/schema'
import { count, eq, gt, isNull, sql } from 'drizzle-orm'
import { writeUsageSnapshot, type UsageCount, type UsageSnapshotMetric } from '../utils/usage'
import { utcDay } from '../utils/utc-day'

// Same split as hosting-plans.ts's team/member limits: `member` is audience, every other
// role is team — except super_admin, the platform operator's own grant.
const MEMBER_ROLE = 'member'
const OPERATOR_ROLE = 'super_admin'

/**
 * Nightly totals per site (server/utils/usage.ts's snapshot metrics): storage, content
 * items, team and site members, plugins, database size. Merges count/storage/byte scans
 * so each table is scanned at most once per night.
 */
export const snapshotUsage = async (now = new Date()) => {
  const db = useDb()
  const day = utcDay(now)

/**
 * Approximate bytes each site takes in the shared D1 database: the big text columns of the
 * tables that grow with use — content and its revisions, media rows (the database fallback
 * keeps whole files there), inbox bodies, form entries, comments, plugin storage and the chatbot. Not an
 * exact on-disk size (D1 doesn't expose one per tenant — see d1-stats.ts), but the same
 * method every night, so it shows which sites are growing and roughly by how much.
 */
  const len = (col: unknown) => sql<number>`coalesce(sum(length(cast(${col} as blob))), 0)`
  const [
    contentStats,
    revisionBytes,
    mediaStats,
    emailStats,
    formStats,
    commentBytes,
    pluginBytes,
    knowledgeBytes,
    chunkBytes,
    chatMessageBytes,
    shopStorage,
    roles,
    invites,
    plugins,
    siteRows,
  ] = await Promise.all([
    db.select({ siteId: contentItems.siteId, count: count(), bytes: len(contentItems.content) }).from(contentItems).groupBy(contentItems.siteId),
    db.select({ siteId: contentItems.siteId, value: len(contentRevisions.content) }).from(contentRevisions)
      .innerJoin(contentItems, eq(contentItems.id, contentRevisions.itemId)).groupBy(contentItems.siteId),
    db.select({ siteId: media.siteId, storage: sql<number>`coalesce(sum(${media.size} + ${media.variantBytes}), 0)`, bytes: len(media.url) }).from(media).groupBy(media.siteId),
    db.select({
      siteId: emailMessages.siteId,
      storage: sql<number>`coalesce(sum(${emailMessages.storedBytes}), 0)`,
      bytes: sql<number>`coalesce(sum(length(cast(${emailMessages.textBody} as blob))), 0) + coalesce(sum(length(cast(${emailMessages.htmlBody} as blob))), 0)`,
    }).from(emailMessages).groupBy(emailMessages.siteId),
    db.select({ siteId: formSubmissions.siteId, storage: sql<number>`coalesce(sum(${formSubmissions.storedBytes}), 0)`, bytes: len(formSubmissions.data) }).from(formSubmissions).groupBy(formSubmissions.siteId),
    db.select({ siteId: comments.siteId, value: len(comments.body) }).from(comments).groupBy(comments.siteId),
    db.select({ siteId: pluginStorage.siteId, value: len(pluginStorage.value) }).from(pluginStorage).groupBy(pluginStorage.siteId),
    db.select({ siteId: chatKnowledge.siteId, value: len(chatKnowledge.body) }).from(chatKnowledge).groupBy(chatKnowledge.siteId),
    db.select({ siteId: chatChunks.siteId, value: len(chatChunks.text) }).from(chatChunks).groupBy(chatChunks.siteId),
    db.select({ siteId: chatMessages.siteId, value: len(chatMessages.text) }).from(chatMessages).groupBy(chatMessages.siteId),
    db.select({ siteId: productVariants.siteId, value: sql<number>`coalesce(sum(${productVariants.fileSize}), 0)` }).from(productVariants).groupBy(productVariants.siteId),
    db.select({
      siteId: userSiteRoles.siteId,
      members: sql<number>`sum(case when ${userSiteRoles.role} = ${MEMBER_ROLE} then 1 else 0 end)`,
      team: sql<number>`sum(case when ${userSiteRoles.role} in (${MEMBER_ROLE}, ${OPERATOR_ROLE}) then 0 else 1 end)`,
    }).from(userSiteRoles).groupBy(userSiteRoles.siteId),
    db.select({
      siteId: siteInvitations.siteId,
      members: sql<number>`sum(case when ${siteInvitations.role} = ${MEMBER_ROLE} then 1 else 0 end)`,
      team: sql<number>`sum(case when ${siteInvitations.role} = ${MEMBER_ROLE} then 0 else 1 end)`,
    }).from(siteInvitations).where(gt(siteInvitations.expiresAt, now.toISOString())).groupBy(siteInvitations.siteId),
    db.select({ siteId: dynamicPlugins.siteId, value: count() }).from(dynamicPlugins).groupBy(dynamicPlugins.siteId),
    db.select({ id: sites.id }).from(sites).where(isNull(sites.moveState)),
  ])

  const database = new Map<string, number>()
  const addBytes = (rows: Array<{ siteId: string; value?: number; bytes?: number }>) => {
    for (const r of rows) database.set(r.siteId, (database.get(r.siteId) ?? 0) + Number(r.bytes ?? r.value ?? 0))
  }
  addBytes(contentStats)
  addBytes(revisionBytes)
  addBytes(mediaStats)
  addBytes(emailStats)
  addBytes(formStats)
  addBytes(commentBytes)
  addBytes(pluginBytes)
  addBytes(knowledgeBytes)
  addBytes(chunkBytes)
  addBytes(chatMessageBytes)

  const bySite = (rows: { siteId: string; value?: number; count?: number; storage?: number }[], field: 'value' | 'count' | 'storage' = 'value') =>
    new Map(rows.map(r => [r.siteId, Number(r[field] ?? 0)]))
  const addUp = (a: Map<string, number>, b: Map<string, number>) => {
    const out = new Map(a)
    for (const [id, n] of b) out.set(id, (out.get(id) ?? 0) + n)
    return out
  }
  const values: Record<UsageSnapshotMetric, Map<string, number>> = {
    storage_bytes: addUp(addUp(addUp(bySite(mediaStats, 'storage'), bySite(emailStats, 'storage')), bySite(shopStorage)), bySite(formStats, 'storage')),
    content_items: bySite(contentStats, 'count'),
    team_members: addUp(new Map(roles.map(r => [r.siteId, Number(r.team)])), new Map(invites.map(i => [i.siteId, Number(i.team)]))),
    site_members: addUp(new Map(roles.map(r => [r.siteId, Number(r.members)])), new Map(invites.map(i => [i.siteId, Number(i.members)]))),
    plugins: bySite(plugins),
    database_bytes: database,
  }

  const rows: UsageCount[] = siteRows.flatMap(site =>
    (Object.keys(values) as UsageSnapshotMetric[]).map(metric => ({
      siteId: site.id,
      day,
      metric,
      value: values[metric].get(site.id) ?? 0,
    })),
  )
  await writeUsageSnapshot(db, rows)
  return { sites: siteRows.length, rows: rows.length }
}
