import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { useReplicaDb } from '../../utils/db'
import { contentItems, contentTypes } from '@nuxflow/db/schema'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { rateLimit } from '../../utils/rate-limit'
import { parseQuery } from '../../utils/validate'
import { parsePagination } from '../../utils/pagination'
import { withPublicPaths } from '../../utils/seo'
import { getActiveLocales } from '../../utils/locale-cache'
import { requireSiteId } from '../../utils/site-context'
import { searchIndexPaged } from '../../utils/search'
import type { SearchExcerptSegment, SearchResponse } from '../../../shared/lib/search-types'

const querySchema = z.object({
  q: z.string().optional(),
  type: z.string().max(100).optional(),
  locale: z.string().max(10).optional(),
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
})

// Splits an FTS5 snippet() result on the literal <mark>/</mark> delimiters we
// asked it to insert, so the frontend can render each piece as plain text
// (auto-escaped) instead of trusting the whole string as HTML. The excerpt is
// author-controlled content (excerpt / seo_description) — rendering it as raw
// HTML would let any author-role account plant a stored XSS payload that fires
// for every visitor who searches a matching term.
function parseSnippet(snippet: string): SearchExcerptSegment[] {
  const segments: SearchExcerptSegment[] = []
  let highlighted = false
  for (const part of snippet.split(/(<mark>|<\/mark>)/)) {
    if (part === '<mark>') { highlighted = true; continue }
    if (part === '</mark>') { highlighted = false; continue }
    if (part) segments.push({ text: part, highlighted })
  }
  // A snippet with no words at all (just "." from a page whose text starts with
  // punctuation, QA GAP-010) says nothing: show no excerpt instead.
  return segments.some(seg => /[\p{L}\p{N}]/u.test(seg.text)) ? segments : []
}

export default defineEventHandler(async (event) => {
  // Unauthenticated and hits D1 directly on every request (no edge cache, since results
  // are query-dependent). 60/minute per IP is generous for real interactive search usage
  // while still bounding a scripted flood against D1.
  await rateLimit(event, { limit: 60, windowMs: 60_000, keyPrefix: 'search' })

  const siteId = requireSiteId(event)
  const parsed = parseQuery(event, querySchema)
  const q = parsed.q?.trim()
  const typeSlug = parsed.type?.trim() || undefined
  const locale = parsed.locale?.trim() || undefined
  const { page, limit, offset } = parsePagination(parsed, 20, 50)

  // Unauthenticated, read-only and uncached — the ideal case for a D1 read replica when
  // one is enabled (see useReplicaDb in server/utils/db.ts).
  const db = useReplicaDb(event)

  const [siteTypes, activeLocales] = await Promise.all([
    db.select({ slug: contentTypes.slug, name: contentTypes.name })
      .from(contentTypes)
      .where(eq(contentTypes.siteId, siteId))
      .orderBy(asc(contentTypes.name)),
    getActiveLocales(db, siteId),
  ])
  const locales = [...activeLocales].sort()

  if (!q || q.length < 2 || q.length > 200) {
    return { results: [], total: 0, page, limit, hasMore: false, types: siteTypes, locales } satisfies SearchResponse
  }

  const { hits, total } = await searchIndexPaged(db, siteId, q, { limit, offset, typeSlug, locale })
  if (!hits.length) {
    return { results: [], total, page, limit, hasMore: false, types: siteTypes, locales } satisfies SearchResponse
  }

  const ids = hits.map(h => h.contentItemId)
  const items = await db
    .select({ id: contentItems.id, slug: contentItems.slug, locale: contentItems.locale, sourceItemId: contentItems.sourceItemId })
    .from(contentItems)
    .where(and(eq(contentItems.siteId, siteId), inArray(contentItems.id, ids)))
  const pathById = new Map((await withPublicPaths(db, siteId, items)).map(i => [i.id, i.path]))

  const results = hits.map(h => ({
    id: h.contentItemId,
    title: h.title,
    excerptSegments: parseSnippet(h.excerpt),
    path: pathById.get(h.contentItemId) ?? null,
    typeSlug: h.typeSlug,
    typeName: h.typeName,
    locale: h.locale,
  }))

  return {
    results,
    total,
    page,
    limit,
    hasMore: offset + results.length < total,
    types: siteTypes,
    locales,
  } satisfies SearchResponse
})
