import { defineEventHandler, getRouterParam } from 'h3'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { contentItems, contentTaxonomyTerms, products, productVariants } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { getContentItemOrThrow } from '../../../../utils/content-queries'
import { assertNotTrashed } from '../../../../utils/content-trash'
import { requireSiteId } from '../../../../utils/site-context'
import { assertWithinPlan } from '../../../../utils/hosting-plans'
import { getContentTermIds } from '../../../../utils/taxonomy'
import { buildAuditLogInsert, batchWithAudit } from '../../../../utils/audit'
import { created } from '../../../../utils/response'
import { getSiteInfo } from '../../../../utils/site-info'
import type { BatchItem } from 'drizzle-orm/batch'

function cloneCanvasWithFreshIds(content: unknown): unknown {
  if (!content || typeof content !== 'object') return content
  const c = content as { type?: string; blocks?: unknown }
  if (c.type !== 'canvas' || !Array.isArray(c.blocks)) return structuredClone(content)

  const regen = (blocks: unknown[]): unknown[] => blocks.map((raw) => {
    if (!raw || typeof raw !== 'object') return raw
    const b = structuredClone(raw) as { id?: string; children?: Record<string, unknown[]> }
    b.id = ulid()
    if (b.children && typeof b.children === 'object') {
      const next: Record<string, unknown[]> = {}
      for (const [k, v] of Object.entries(b.children)) {
        next[k] = Array.isArray(v) ? regen(v) : []
      }
      b.children = next
    }
    return b
  })

  return { ...c, blocks: regen(c.blocks) }
}

/**
 * Duplicates a content item (page, post, or custom type) as a fresh draft copy,
 * regenerating Canvas block IDs and preserving SEO metadata, custom fields, and tags.
 * An event keeps its details (dates, place, bookings set-up) — the usual reason to copy one
 * is next week's session — and a product keeps its options and variants. Neither takes
 * bookings or orders until the copy is published.
 */
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'author')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const existing = await getContentItemOrThrow(db, siteId, id, 'Content item not found')
  assertNotTrashed(existing)
  await assertWithinPlan(event, 'content')
  const product = await db.query.products.findFirst({
    where: and(eq(products.contentItemId, id), eq(products.siteId, siteId)),
  })
  if (product) await assertWithinPlan(event, 'products')

  // Find a unique slug (`slug-copy`, `slug-copy-2`, ...)
  const baseSlug = `${existing.slug.replace(/-copy(?:-\d+)?$/, '')}-copy`.slice(0, 480)
  let slug = baseSlug
  for (let n = 2; ; n++) {
    const clash = await db.query.contentItems.findFirst({
      where: and(eq(contentItems.siteId, siteId), eq(contentItems.slug, slug)),
      columns: { id: true },
    })
    if (!clash) break
    slug = `${baseSlug}-${n}`
  }

  // Strip passwordHash so a duplicated password-protected page doesn't silently share a hash.
  let nextSettings: Record<string, unknown> | null = null
  let nextVisibility: 'public' | 'members' | 'password' = existing.visibility === 'members' ? 'members' : 'public'
  if (existing.settings && typeof existing.settings === 'object') {
    const { passwordHash: _ignored, ...rest } = existing.settings as Record<string, unknown>
    if (rest.access === 'password') {
      rest.access = 'public'
      nextVisibility = 'public'
    }
    if (Object.keys(rest).length > 0) nextSettings = rest
  }

  // A copy of a translation stands on its own (another translation into the same language
  // would clash with the one it was copied from), so it's in the site's own language.
  const locale = existing.sourceItemId
    ? ((await getSiteInfo(event, siteId))?.locale || existing.locale)
    : existing.locale

  const newId = ulid()
  const newTitle = `Copy of ${existing.title}`.slice(0, 500)
  const termIds = await getContentTermIds(db, id)

  const itemInsert = db.insert(contentItems).values({
    id: newId,
    siteId,
    typeId: existing.typeId,
    authorId: userId,
    slug,
    title: newTitle,
    status: 'draft',
    visibility: nextVisibility,
    content: cloneCanvasWithFreshIds(existing.content),
    excerpt: existing.excerpt,
    ogImage: existing.ogImage,
    seoTitle: existing.seoTitle,
    seoDescription: existing.seoDescription,
    canonicalUrl: null,
    focusKeyword: existing.focusKeyword,
    metaRobots: existing.metaRobots,
    settings: nextSettings,
    fields: existing.fields ? structuredClone(existing.fields) : null,
    allowComments: existing.allowComments,
    locale,
    // The event's details. A postponed/cancelled notice belongs to the original date.
    eventStartAt: existing.eventStartAt,
    eventEndAt: existing.eventEndAt,
    eventAllDay: existing.eventAllDay,
    eventLocation: existing.eventLocation,
    eventUrl: existing.eventUrl,
    eventRecurrence: existing.eventRecurrence,
    eventRsvpEnabled: existing.eventRsvpEnabled,
    eventRsvpCapacity: existing.eventRsvpCapacity,
    eventRsvpClosesAt: existing.eventRsvpClosesAt,
    eventRsvpCloseHours: existing.eventRsvpCloseHours,
    eventReminderHours: existing.eventReminderHours,
    eventSecondReminderHours: existing.eventSecondReminderHours,
    eventPrice: existing.eventPrice,
    eventCurrency: existing.eventCurrency,
    eventCancelHours: existing.eventCancelHours,
    eventPassesAllowed: existing.eventPassesAllowed,
    eventPassCredits: existing.eventPassCredits,
    eventTeacherId: existing.eventTeacherId,
    eventRoomId: existing.eventRoomId,
  })

  const writes: [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]] = [itemInsert]
  if (termIds.length > 0) {
    writes.push(db.insert(contentTaxonomyTerms).values(termIds.map(termId => ({ contentItemId: newId, termId }))))
  }
  if (product) {
    // Options, prices and stock come across; download files don't (each variant's file is
    // its own object in storage — upload it again on the copy).
    writes.push(db.insert(products).values({ contentItemId: newId, siteId, optionNames: product.optionNames, images: product.images }))
    const variants = await db.query.productVariants.findMany({
      where: and(eq(productVariants.contentItemId, id), eq(productVariants.siteId, siteId)),
    })
    for (const v of variants) {
      writes.push(db.insert(productVariants).values({
        id: ulid(),
        siteId,
        contentItemId: newId,
        sku: v.sku,
        options: v.options,
        priceMinor: v.priceMinor,
        compareAtMinor: v.compareAtMinor,
        stock: v.stock,
        weightGrams: v.weightGrams,
        kind: v.kind,
        imageUrl: v.imageUrl,
        sortOrder: v.sortOrder,
        isActive: v.isActive,
      }))
    }
  }
  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'create',
    resource: 'content_item',
    resourceId: newId,
    after: { duplicatedFrom: id, slug, title: newTitle },
  })
  await batchWithAudit(db, writes, auditInsert)

  return created(event, { id: newId, slug, title: newTitle })
})
