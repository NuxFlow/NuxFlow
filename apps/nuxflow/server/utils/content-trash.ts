/**
 * The Trash for content items (content-editor audit F1).
 *
 * Deleting an item moves it to the Trash: status `trashed`, off the site (every public read
 * requires `published`), its preview link and any working copy gone, and its address freed
 * (the slug becomes `<slug>--trashed-<id>`; the old one is kept in `trashed_slug`). An
 * original takes its translations with it, as a delete always did. Restoring brings items
 * back as drafts, at their old address when it's still free. Anything in the Trash longer
 * than TRASH_DAYS is deleted for good by the nightly prune.
 */
import type { H3Event } from 'h3'
import { z } from 'zod'
import { and, eq, isNotNull, lt, sql } from 'drizzle-orm'
import { contentDrafts, contentItems, productVariants } from '@nuxflow/db/schema'
import type { Db } from './db'
import { buildAuditLogInsert, batchWithAudit } from './audit'
import { getContentItemOrThrow, getContentItem } from './content-queries'
import { afterContentWrite, type ContentRow } from './content-after-write'
import { activeDownloadsProblem, deleteShopFiles } from './shop-downloads'
import { scopedById } from './db-helpers'
import { purgeContentCache } from './edge-cache'
import { contentSlugProblem, getContentTermIds, getTermRefsWithAncestors } from './taxonomy'
import { waitUntil } from './cf-env'
import { deleteContentEmbedding } from './embeddings'
import { indexablePathsForItems, submitToIndexNow } from './indexnow'
import { queueContentHook } from './plugin-hooks'
import { hasPaidUpcomingBookings } from './event-rsvp/organiser'
import { freeArchiveSlug } from './backup-restore/shared'
import { conflict } from './response'
import { saveRedirects } from './redirects'
import { publicPathForItem } from './seo'
import { getSiteInfo } from './site-info'

import { TRASH_DAYS } from '../../shared/lib/content-trash'

export { TRASH_DAYS }

/** The address a trashed item holds meanwhile, so its own is free for a new page. */
export function trashedSlugFor(slug: string, id: string): string {
  return `${slug}--trashed-${id.slice(-6).toLowerCase()}`
}

/** Refuses an action on an item in the Trash: it has to be restored first. */
export function assertNotTrashed(item: { status: string }): void {
  if (item.status === 'trashed') conflict('This is in the Trash. Restore it first.', { code: 'trashed' })
}

/** Refusals shared by Trash and delete: what removing this item would break. */
async function assertRemovable(event: H3Event, db: Db, siteId: string, item: { id: string, slug: string, sourceItemId: string | null }, verb: string): Promise<void> {
  // The site's address would answer with nothing. Another page has to become the homepage first.
  if ((item.slug === 'home') && !item.sourceItemId) {
    conflict(`This is your homepage. Make another page the homepage first (Set as homepage in its editor), then ${verb} this one.`)
  }
  // Removing the event takes it off the site with places still sold, and deleting it would
  // delete its bookings and any record of who is owed what.
  if (await hasPaidUpcomingBookings(db, siteId, item.id)) {
    conflict('This event has paid bookings still to come. Cancel its dates from the attendee list first, so people get their money back.')
  }
  // A product's downloads are served from its files, which go with it.
  const downloadsProblem = await activeDownloadsProblem(event, { productId: item.id }, verb)
  if (downloadsProblem) conflict(downloadsProblem, { code: 'active_downloads' })
}

/** The item and, for an original, its translations that are in the same state. */
async function withTranslations(db: Db, siteId: string, item: ContentRow, trashed: boolean): Promise<ContentRow[]> {
  if (item.sourceItemId) return [item]
  const translations = await db.query.contentItems.findMany({
    where: and(eq(contentItems.siteId, siteId), eq(contentItems.sourceItemId, item.id)),
  })
  return [item, ...translations.filter(t => (t.status === 'trashed') === trashed)]
}

/**
 * What a live page's address does once it's in the Trash (SEO audit C2): a 301 to another
 * page, 410 Gone, or nothing (404, the default). Only for items that were published.
 */
export type TrashAddressRule = { to: string; statusCode: 301 } | { statusCode: 410 }

/** Where a trashed page's address may be sent: a site path or an http(s) URL. */
export const trashRedirectTarget = z.string().trim().min(1).max(2048)
  .refine(v => (v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\')) || /^https?:\/\/[^/]/i.test(v), 'Enter a page address starting with / or an http(s) URL')

/**
 * The public addresses of these items. A translation's is built from its original's slug:
 * `knownSlugs` (id → slug) for originals being moved with it, else the stored one.
 */
async function publicPathsOf(
  event: H3Event,
  db: Db,
  siteId: string,
  items: { slug: string; locale: string | null; sourceItemId: string | null }[],
  knownSlugs: Map<string, string>,
): Promise<string[]> {
  const defaultLocale = (await getSiteInfo(event, siteId))?.locale || 'en'
  const out: string[] = []
  for (const i of items) {
    let sourceSlug: string | null = null
    if (i.sourceItemId) {
      sourceSlug = knownSlugs.get(i.sourceItemId) ?? (await getContentItem(db, siteId, i.sourceItemId, { slug: true }))?.slug ?? null
      if (!sourceSlug) continue
    }
    out.push(publicPathForItem({ slug: i.slug, locale: i.locale, sourceSlug }, defaultLocale))
  }
  return out
}

/** Moves an item (and an original's translations) to the Trash. */
export async function moveToTrash(
  event: H3Event,
  db: Db,
  siteId: string,
  id: string,
  actorUserId: string | null,
  opts: { addressRule?: TrashAddressRule } = {},
): Promise<{ ids: string[]; redirected: string[] }> {
  const item = await getContentItemOrThrow(db, siteId, id, 'Not found') as ContentRow
  if (item.status === 'trashed') return { ids: [], redirected: [] }
  await assertRemovable(event, db, siteId, item, 'move it to the Trash')
  const items = await withTranslations(db, siteId, item, false)
  // The addresses that were live, for the redirect or Gone rule the editor chose.
  const live = items.filter(i => i.status === 'published')
  let redirected: string[] = []
  if (opts.addressRule && live.length) {
    redirected = (await publicPathsOf(event, db, siteId, live, new Map([[item.id, item.slug]])))
      .filter(p => p !== '/' && !(opts.addressRule!.statusCode === 301 && p === opts.addressRule!.to))
  }
  const now = new Date().toISOString()
  const writes = items.flatMap(i => [
    db.update(contentItems).set({
      status: 'trashed',
      trashedAt: now,
      trashedSlug: i.slug,
      slug: trashedSlugFor(i.slug, i.id),
      previewToken: null,
      previewTokenExpiresAt: null,
      version: sql`${contentItems.version} + 1`,
      updatedAt: sql`(datetime('now'))`,
    }).where(scopedById(contentItems.id, i.id, contentItems.siteId, siteId)),
    db.delete(contentDrafts).where(and(eq(contentDrafts.itemId, i.id), eq(contentDrafts.siteId, siteId))),
  ])
  await batchWithAudit(db, writes, buildAuditLogInsert(event, actorUserId, {
    action: 'trash',
    resource: 'content_item',
    resourceId: id,
    before: { title: item.title, slug: item.slug, status: item.status, translations: items.length - 1 },
    ...(redirected.length ? { after: { addressRule: opts.addressRule, paths: redirected } } : {}),
  }))
  if (redirected.length) {
    const rule = opts.addressRule!
    await saveRedirects(db, siteId, redirected.map(from => rule.statusCode === 410
      ? { from, to: '', statusCode: 410 as const }
      : { from, to: rule.to, statusCode: 301 as const }), { overwrite: true })
  }
  for (const before of items) {
    const after = await getContentItem(db, siteId, before.id) as ContentRow | undefined
    await afterContentWrite(event, db, siteId, before, after ?? null, { actorUserId })
  }
  return { ids: items.map(i => i.id), redirected }
}

/**
 * Brings an item (and an original's trashed translations) back as drafts. Returns the
 * address it got: its old one, or the nearest free one when that's been taken meanwhile.
 */
export async function restoreFromTrash(event: H3Event, db: Db, siteId: string, id: string, actorUserId: string | null): Promise<{ slug: string, slugChanged: boolean }> {
  const item = await getContentItemOrThrow(db, siteId, id, 'Not found') as ContentRow
  if (item.status !== 'trashed') conflict('This isn\'t in the Trash.')
  if (item.sourceItemId) {
    const source = await getContentItem(db, siteId, item.sourceItemId, { status: true })
    if (source?.status === 'trashed') conflict('Its original page is in the Trash too. Restore the original: its translations come back with it.')
  }
  const items = await withTranslations(db, siteId, item, true)
  const slugs = new Map<string, string>()
  for (const i of items) {
    const wanted = i.trashedSlug || i.slug
    slugs.set(i.id, await freeArchiveSlug(wanted, async s => Boolean(await contentSlugProblem(db, siteId, s, i.id)) || [...slugs.values()].includes(s)))
  }
  const writes = items.map(i => db.update(contentItems).set({
    status: 'draft',
    slug: slugs.get(i.id)!,
    trashedAt: null,
    trashedSlug: null,
    version: sql`${contentItems.version} + 1`,
    updatedAt: sql`(datetime('now'))`,
  }).where(scopedById(contentItems.id, i.id, contentItems.siteId, siteId)))
  // A redirect or Gone rule on a restored address would hide the page once it's published
  // again (rules are checked before pages): the page is back, so its addresses are its own.
  const restoredPaths = await publicPathsOf(event, db, siteId, items.map(i => ({ ...i, slug: slugs.get(i.id)! })), slugs)
  await saveRedirects(db, siteId, [], { overwrite: true, removeFrom: restoredPaths.filter(p => p !== '/') })
  await batchWithAudit(db, writes, buildAuditLogInsert(event, actorUserId, {
    action: 'restore_from_trash',
    resource: 'content_item',
    resourceId: id,
    after: { title: item.title, slug: slugs.get(item.id), translations: items.length - 1 },
  }))
  for (const before of items) {
    const after = await getContentItem(db, siteId, before.id) as ContentRow | undefined
    await afterContentWrite(event, db, siteId, before, after ?? null, { actorUserId })
  }
  const slug = slugs.get(item.id)!
  return { slug, slugChanged: slug !== (item.trashedSlug || item.slug) }
}

/**
 * Deletes an item for good, with its translations (and through the FK cascade its terms,
 * comments, revisions and product rows). A product's download files are deleted too.
 */
export async function deleteContentPermanently(event: H3Event, db: Db, siteId: string, id: string, actorUserId: string | null): Promise<void> {
  const existing = await getContentItemOrThrow(db, siteId, id, 'Not found', {
    id: true, title: true, slug: true, status: true, visibility: true, locale: true, sourceItemId: true, typeId: true, metaRobots: true, trashedSlug: true,
  })
  await assertRemovable(event, db, siteId, { ...existing, slug: existing.trashedSlug || existing.slug }, 'delete it')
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

  // A product's download files: the variant rows go with the item (FK cascade), the files don't.
  const files = await db.select({ key: productVariants.fileKey }).from(productVariants)
    .where(and(eq(productVariants.contentItemId, id), eq(productVariants.siteId, siteId), isNotNull(productVariants.fileKey)))
  // Translations first: the original's delete would otherwise null their sourceItemId.
  await batchWithAudit(db, [...translationsDelete, itemDelete], buildAuditLogInsert(event, actorUserId, {
    action: 'delete',
    resource: 'content_item',
    resourceId: id,
    before: existing,
  }))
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
}

/**
 * Items whose time in the Trash is up, by site (originals first: their translations go with
 * them). At most `limit` per run.
 */
export async function expiredTrash(db: Db, now = Date.now(), limit = 200): Promise<{ id: string, siteId: string }[]> {
  const cutoff = new Date(now - TRASH_DAYS * 86_400_000).toISOString()
  return await db.select({ id: contentItems.id, siteId: contentItems.siteId })
    .from(contentItems)
    .where(and(eq(contentItems.status, 'trashed'), lt(contentItems.trashedAt, cutoff)))
    .orderBy(sql`${contentItems.sourceItemId} is not null`)
    .limit(limit)
}
