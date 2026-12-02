import { defineEventHandler, getRouterParam } from 'h3'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { getContentItemOrThrow } from '../../../utils/content-queries'
import { contentItems, productVariants } from '@nuxflow/db/schema'
import { and, eq, isNotNull } from 'drizzle-orm'
import { activeDownloadsProblem, deleteShopFiles } from '../../../utils/shop-downloads'
import { scopedById } from '../../../utils/db-helpers'
import { purgeContentCache } from '../../../utils/edge-cache'
import { getContentTermIds, getTermRefsWithAncestors } from '../../../utils/taxonomy'
import { waitUntil } from '../../../utils/cf-env'
import { deleteContentEmbedding } from '../../../utils/embeddings'
import { indexablePathsForItems, submitToIndexNow } from '../../../utils/indexnow'
import { queueContentHook } from '../../../utils/plugin-hooks'
import { requireSiteId } from '../../../utils/site-context'
import { hasPaidUpcomingBookings } from '../../../utils/event-rsvp'

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const existing = await getContentItemOrThrow(db, siteId, id, 'Not found', {
    id: true, title: true, slug: true, status: true, visibility: true, locale: true, sourceItemId: true, typeId: true, metaRobots: true,
  })
  // The site's address would answer with nothing. Another page has to become the homepage first.
  if (existing.slug === 'home' && !existing.sourceItemId) {
    throw conflict('This is your homepage. Make another page the homepage first (Set as homepage in its editor), then delete this one.')
  }
  // Deleting the event would delete its bookings, and with them any record of who is owed what.
  if (await hasPaidUpcomingBookings(db, siteId, id)) {
    throw conflict('This event has paid bookings still to come. Cancel its dates from the attendee list first, so people get their money back.')
  }
  // A product's downloads are served from its files, which go with it.
  const downloadsProblem = await activeDownloadsProblem(event, { productId: id }, 'delete it')
  if (downloadsProblem) throw conflict(downloadsProblem, { code: 'active_downloads' })
  const termRefs = await getTermRefsWithAncestors(db, siteId, await getContentTermIds(db, id))
  // Its translations are versions of this page and go with it (left behind, each was served
  // at its own raw slug, like /about-es, with nothing linking it to the deleted original).
  const translations = existing.sourceItemId ? [] : await db.query.contentItems.findMany({
    where: and(eq(contentItems.siteId, siteId), eq(contentItems.sourceItemId, id)),
    columns: { id: true, title: true, slug: true, status: true, visibility: true, locale: true, sourceItemId: true, typeId: true, metaRobots: true },
  })
  const liveItems = [existing, ...translations].filter(i => i.status === 'published' && i.visibility === 'public')
  // Resolved before the delete — a translation's public path needs its source row.
  const livePaths = liveItems.length ? await indexablePathsForItems(db, siteId, liveItems) : []

  const itemDelete = db.delete(contentItems)
    .where(scopedById(contentItems.id, id, contentItems.siteId, siteId))
  const translationsDelete = translations.length
    ? [db.delete(contentItems).where(and(eq(contentItems.siteId, siteId), eq(contentItems.sourceItemId, id)))]
    : []

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'delete',
    resource: 'content_item',
    resourceId: id,
    before: existing,
  })

  // A product's download files: the variant rows go with the item (FK cascade), the files don't.
  const files = await db.select({ key: productVariants.fileKey }).from(productVariants)
    .where(and(eq(productVariants.contentItemId, id), eq(productVariants.siteId, siteId), isNotNull(productVariants.fileKey)))
  // Translations first: the original's delete would otherwise null their sourceItemId.
  await batchWithAudit(db, [...translationsDelete, itemDelete], auditInsert)
  if (files.length) await deleteShopFiles(event, files.map(f => f.key!))

  await purgeContentCache(event, {
    published: existing.status === 'published' || translations.some(t => t.status === 'published'),
    slugs: [existing.slug, ...translations.map(t => t.slug)],
    extraPaths: livePaths,
    taxonomyTerms: termRefs,
  })

  for (const itemId of [id, ...translations.map(t => t.id)]) waitUntil(event, deleteContentEmbedding(event, itemId))
  // IndexNow accepts removed URLs too — engines drop them on their next fetch (a 404).
  if (livePaths.length) {
    waitUntil(event, submitToIndexNow(db, siteId, livePaths).catch(err => console.error('[indexnow] Content delete notification failed:', err)))
  }
  queueContentHook(event, siteId, existing, null, existing)
  for (const t of translations) queueContentHook(event, siteId, t, null, t)

  return noContent(event)
})
