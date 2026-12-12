import { defineEventHandler, getQuery } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { getContentTypeBySlugOrThrow } from '../../../utils/content-queries'
import { parsePagination } from '../../../utils/pagination'
import { hasApiKeyScope, isSiteTeamMember } from '../../../utils/permissions'
import { paginate, countRows } from '@nuxflow/db/queries'
import { contentItems, contentTaxonomyTerms, contentTypes, productVariants, taxonomies, taxonomyTerms, users } from '@nuxflow/db/schema'
import { and, asc, eq, desc, gt, inArray, ne } from 'drizzle-orm'
import { chunk } from '../../../../shared/lib/array'
import { IN_LIST_CHUNK, containsText } from '../../../utils/db-helpers'
import { requireSiteId } from '../../../utils/site-context'
import { parseQuery } from '../../../utils/validate'
import { getShopSettings } from '../../../utils/shop'
import { withPublicPaths } from '../../../utils/seo'
import type { ContentListResponse } from '../../../../shared/lib/content-list-types'

// updatedAfter round-trips contentItems.updatedAt, which is always written as SQLite's
// datetime('now') — space-separated "YYYY-MM-DD HH:MM:SS", not ISO-8601 — so an offline/
// delta-sync client that echoes a server-returned timestamp back here (the endpoint's
// documented use case) must not be rejected by a strict z.string().datetime() check.
// Accepts either that stored format or a client-authored ISO-8601 string.
const updatedAfterSchema = z.string().regex(
  /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?Z?$/,
  'Expected "YYYY-MM-DD HH:MM:SS" or ISO-8601',
)

const querySchema = z.object({
  type: z.string().optional(),
  status: z.enum(['draft', 'review', 'published', 'scheduled', 'archived', 'trashed']).optional(),
  locale: z.string().optional(),
  updatedAfter: updatedAfterSchema.optional(),
  // Only items tagged with this taxonomy term id (the term itself, not its sub-terms —
  // an editor filtering the admin list wants exactly what's assigned).
  term: z.string().optional(),
  // Admin → Content: find by title or slug, sort, and filter by author (the team only).
  q: z.string().trim().max(200).optional(),
  sort: z.enum(['updated', 'oldest', 'title', 'published']).optional(),
  author: z.string().max(64).optional(),
  // SEO → Bulk edit: also send each item's search title, description and robots value.
  seo: z.enum(['1']).optional(),
})

const ALL_TYPES = 'all'

const SORTS = {
  updated: [desc(contentItems.updatedAt)],
  oldest: [asc(contentItems.createdAt)],
  title: [asc(contentItems.title)],
  published: [desc(contentItems.publishedAt), desc(contentItems.updatedAt)],
} as const

export default defineEventHandler(async (event) => {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  // The Zod schema only covers the fields this route branches on (type/status/locale/
  // updatedAfter) and strips unrecognized keys, so page/limit are read from the raw query
  // via parsePagination, which already has its own lenient Number()-coercion + default/
  // clamp logic and doesn't need Zod validation on top of it.
  const query = parseQuery(event, querySchema)
  const typeSlug = query.type || 'page'

  // A caller may only see non-published content (or filter by status at all) if they
  // are on THIS site's team — not merely "has some valid session or API key", and not a
  // `member` (a site visitor who registered or subscribed). User accounts/sessions are
  // global across this multi-tenant install, so a bare session check would let anyone
  // with an account on ANY site list another tenant's drafts. API-key requests are
  // already scoped: 03.api-key-auth.ts only sets apiKeyUserId for a live team role on
  // this exact site, and a key also needs read:content: one made only to deploy themes or
  // plugins gets what the public gets.
  const isTeam = event.context.apiKeyUserId
    ? hasApiKeyScope(event, 'read:content')
    : await isSiteTeamMember(event)

  // `type=all`: every type in one list (Admin → All content), each item naming its type.
  const allTypes = typeSlug === ALL_TYPES
  const siteTypes = allTypes
    ? await db.select({ id: contentTypes.id, slug: contentTypes.slug, name: contentTypes.name, singularName: contentTypes.singularName }).from(contentTypes).where(eq(contentTypes.siteId, siteId))
    : []
  const type = allTypes
    ? { id: ALL_TYPES, slug: ALL_TYPES, name: 'All content' }
    : await getContentTypeBySlugOrThrow(db, siteId, typeSlug, `Content type "${typeSlug}" not found`)

  const conditions = [eq(contentItems.siteId, siteId), ...(allTypes ? [] : [eq(contentItems.typeId, type.id)])]

  // Everyone else (members, unauthenticated callers) sees only published PUBLIC content —
  // a members-only, password-protected or private item's title and slug are not theirs
  // to list (a slug like "smith-wedding" gives a client gallery away).
  if (!isTeam) {
    conditions.push(eq(contentItems.status, 'published'), eq(contentItems.visibility, 'public'))
  } else if (query.status) {
    conditions.push(eq(contentItems.status, query.status))
  } else {
    // The Trash is listed only when asked for (status=trashed).
    conditions.push(ne(contentItems.status, 'trashed'))
  }

  // Filter by locale
  if (query.locale) {
    conditions.push(eq(contentItems.locale, query.locale))
  }

  if (query.term) {
    // Scoped through the term's taxonomy to this site, so a foreign term id matches nothing.
    conditions.push(inArray(contentItems.id, db.select({ id: contentTaxonomyTerms.contentItemId })
      .from(contentTaxonomyTerms)
      .innerJoin(taxonomyTerms, eq(taxonomyTerms.id, contentTaxonomyTerms.termId))
      .innerJoin(taxonomies, eq(taxonomies.id, taxonomyTerms.taxonomyId))
      .where(and(eq(contentTaxonomyTerms.termId, query.term), eq(taxonomies.siteId, siteId)))))
  }

  // Search, by title or slug — the team's list only (the public has its own search).
  // %, _ and \ typed in are matched literally (escaped), not as LIKE wildcards.
  const q = isTeam ? query.q : undefined
  if (q) {
    conditions.push(containsText([contentItems.title, contentItems.slug], q)!)
  }
  if (isTeam && query.author) conditions.push(eq(contentItems.authorId, query.author))

  // Delta sync: return only items modified after a given timestamp.
  // Used by offline clients on reconnect to fetch only what changed.
  // Hits idx_content_items_site_updated (site_id, updated_at) index.
  if (query.updatedAfter) {
    conditions.push(gt(contentItems.updatedAt, query.updatedAfter))
  }

  // Delta sync clients (updatedAfter) rely on getting every changed row back
  // in one response, so pagination — and the total count that goes with it —
  // only applies to the normal listing case.
  const { page, limit, offset } = parsePagination(getQuery(event), 50)
  const where = and(...conditions)
  const columns = {
    id: true, title: true, slug: true, status: true, publishedAt: true, updatedAt: true, authorId: true, version: true, locale: true, sourceItemId: true,
    eventStartAt: true, eventEndAt: true, eventAllDay: true, trashedAt: true, typeId: true,
  } as const

  if (query.updatedAfter) {
    const items = await db.query.contentItems.findMany({
      where, orderBy: [desc(contentItems.updatedAt)], columns, limit: 500,
    })
    return { items, type, page, limit } satisfies ContentListResponse
  }

  const orderBy = [...SORTS[query.sort ?? 'updated']]
  const { items, total } = await paginate(
    countRows(db, contentItems, where),
    () => db.query.contentItems.findMany({ where, orderBy, columns, limit, offset }),
  )

  // Who wrote each, for the team's list (a name, never an email).
  const authorIds = isTeam ? [...new Set(items.map(i => i.authorId).filter((x): x is string => Boolean(x)))] : []
  const names = new Map<string, string>()
  for (const ids of chunk(authorIds, IN_LIST_CHUNK)) {
    for (const u of await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))) names.set(u.id, u.name)
  }
  // Each item's public address, so the team's list can show its views (a translation lives
  // at /{locale}/{original's slug}, not at its own slug).
  const paths = isTeam ? await withPublicPaths(db, siteId, items) : []
  // The Author filter's choices: everyone with an item of this type (first page only —
  // the list asks again only when the filters change). Bounded by the site's team.
  const authors = isTeam && page === 1
    ? (await db.selectDistinct({ id: users.id, name: users.name })
        .from(contentItems)
        .innerJoin(users, eq(users.id, contentItems.authorId))
        .where(and(eq(contentItems.siteId, siteId), ...(allTypes ? [] : [eq(contentItems.typeId, type.id)])))
        .orderBy(asc(users.name)))
    : undefined
  const seoById = new Map<string, { seoTitle: string | null; seoDescription: string | null; metaRobots: string | null }>()
  if (isTeam && query.seo) {
    for (const ids of chunk(items.map(i => i.id), IN_LIST_CHUNK)) {
      const rows = await db.select({ id: contentItems.id, seoTitle: contentItems.seoTitle, seoDescription: contentItems.seoDescription, metaRobots: contentItems.metaRobots })
        .from(contentItems)
        .where(and(eq(contentItems.siteId, siteId), inArray(contentItems.id, ids)))
      for (const { id, ...seo } of rows) seoById.set(id, seo)
    }
  }
  const typeById = new Map(siteTypes.map(t => [t.id, t]))
  const withAuthors = items.map((i, n) => ({
    ...i,
    ...(allTypes ? { typeSlug: typeById.get(i.typeId)?.slug ?? null, typeName: typeById.get(i.typeId)?.singularName ?? null } : {}),
    authorName: i.authorId ? (names.get(i.authorId) ?? null) : null,
    ...(isTeam ? { path: paths[n]!.path } : {}),
    ...seoById.get(i.id),
  }))

  // For the team's Products list, include variant price range and stock summary at a glance.
  if (isTeam && typeSlug === 'product' && withAuthors.length > 0) {
    const shop = await getShopSettings(event)
    const productIds = withAuthors.map(i => i.sourceItemId ?? i.id)
    const variantsByProduct = new Map<string, Array<{ priceMinor: number; stock: number | null }>>()
    for (const ids of chunk([...new Set(productIds)], IN_LIST_CHUNK)) {
      const rows = await db
        .select({ contentItemId: productVariants.contentItemId, priceMinor: productVariants.priceMinor, stock: productVariants.stock })
        .from(productVariants)
        .where(and(eq(productVariants.siteId, siteId), eq(productVariants.isActive, true), inArray(productVariants.contentItemId, ids)))
      for (const v of rows) {
        const list = variantsByProduct.get(v.contentItemId) ?? []
        list.push({ priceMinor: v.priceMinor, stock: v.stock })
        variantsByProduct.set(v.contentItemId, list)
      }
    }
    const withProducts = withAuthors.map((item) => {
      const variants = variantsByProduct.get(item.sourceItemId ?? item.id) ?? []
      if (variants.length === 0) return { ...item, priceMinMinor: null, priceMaxMinor: null, currency: shop.currency, stockTotal: null, lowStock: false }
      const prices = variants.map(v => v.priceMinor)
      const tracked = variants.filter(v => v.stock !== null)
      const stockTotal = tracked.length > 0 ? tracked.reduce((sum, v) => sum + (v.stock ?? 0), 0) : null
      const lowStock = tracked.some(v => (v.stock ?? 0) <= 5)
      return {
        ...item,
        priceMinMinor: Math.min(...prices),
        priceMaxMinor: Math.max(...prices),
        currency: shop.currency,
        stockTotal,
        lowStock,
      }
    })
    return { items: withProducts, type, page, limit, total, ...(authors ? { authors } : {}) } satisfies ContentListResponse
  }

  return { items: withAuthors, type, page, limit, total, ...(authors ? { authors } : {}) } satisfies ContentListResponse
})
