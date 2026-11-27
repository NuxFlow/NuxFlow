import { defineEventHandler, getRequestURL, setHeader } from 'h3'
import { useReplicaDb } from '../../../utils/db'
import { contentItems } from '@nuxflow/db/schema'
import { and, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { rateLimit } from '../../../utils/rate-limit'
import { semanticSearch } from '../../../utils/embeddings'
import { parseQuery } from '../../../utils/validate'
import { withPublicPaths } from '../../../utils/seo'
import { withEdgeCacheKey } from '../../../utils/edge-cache'
import { requireSiteId } from '../../../utils/site-context'
import type { SemanticResponse } from '../../../../shared/lib/search-types'

const querySchema = z.object({ q: z.string().optional() })

/**
 * Semantic (vector) search — a supplement to FTS5 keyword search (search.get.ts), not a
 * replacement (see CLAUDE.md's Search section). Same public, unauthenticated, rate-limited
 * shape as search.get.ts, and the same content-visibility scope: only published/public
 * content items ever get a vector (see upsertContentEmbedding in embeddings.ts), so this
 * route needs no extra access check beyond what already gates the vectors' existence.
 * Returns `{ available: false }` when no Vectorize index is configured (it's opt-in — see
 * wrangler.toml.example) so the frontend can hide the "semantic search" option entirely
 * rather than show a search box that always returns zero results.
 */
export default defineEventHandler(async (event) => {
  await rateLimit(event, { limit: 60, windowMs: 60_000, keyPrefix: 'search-semantic' })

  const siteId = requireSiteId(event)
  const q = parseQuery(event, querySchema).q?.trim()

  if (!q || q.length < 2 || q.length > 500) return { available: true, results: [] }

  const normalized = q.toLowerCase()
  const cacheUrl = `${getRequestURL(event).origin}/api/v1/search/semantic?q=${encodeURIComponent(normalized)}`
  setHeader(event, 'Cache-Control', 'public, max-age=300, stale-while-revalidate=3600')

  return withEdgeCacheKey(event, cacheUrl, 300, async () => {
    const matches = await semanticSearch(event, siteId, q, 10)
    if (matches === null) return { available: false, results: [] }
    if (!matches.length) return { available: true, results: [] }

    const db = useReplicaDb(event)
    const ids = matches.map(m => m.contentItemId)
    // Re-checked here rather than trusting that a vector only exists for public content:
    // removing one is best-effort and asynchronous (embeddings.ts), so a just-unpublished or
    // members-only item can still match for a while. Title comes from the row, not the
    // vector's metadata, for the same reason.
    const items = await db
      .select({ id: contentItems.id, slug: contentItems.slug, title: contentItems.title, locale: contentItems.locale, sourceItemId: contentItems.sourceItemId })
      .from(contentItems)
      .where(and(
        inArray(contentItems.id, ids),
        eq(contentItems.siteId, siteId),
        eq(contentItems.status, 'published'),
        eq(contentItems.visibility, 'public'),
      ))
    const itemMap = new Map((await withPublicPaths(db, siteId, items)).map(i => [i.id, i]))

    const results = matches
      .filter(m => itemMap.has(m.contentItemId))
      .map(m => ({
        id: m.contentItemId,
        title: itemMap.get(m.contentItemId)!.title,
        score: m.score,
        path: itemMap.get(m.contentItemId)!.path,
      }))

    return { available: true, results } satisfies SemanticResponse
  })
})
