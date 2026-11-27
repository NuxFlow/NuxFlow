import { defineEventHandler, setHeader } from 'h3'
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import { contentItems, contentTypes } from '@nuxflow/db/schema'
import { useReplicaDb } from '../../utils/db'
import { withEdgeCache } from '../../utils/edge-cache'
import { requireSiteId } from '../../utils/site-context'

const CACHE_MAX_AGE = 300

/**
 * Public blog date archives: returns year/month buckets with published public post counts
 * for this site, newest first.
 */
export default defineEventHandler(async (event) => {
  const db = useReplicaDb(event)
  const siteId = requireSiteId(event)

  setHeader(event, 'Cache-Control', `public, max-age=${CACHE_MAX_AGE}, stale-while-revalidate=3600`)

  return withEdgeCache(event, CACHE_MAX_AGE, async () => {
    const postType = await db.query.contentTypes.findFirst({
      where: and(eq(contentTypes.siteId, siteId), eq(contentTypes.slug, 'post')),
      columns: { id: true },
    })
    if (!postType) return { months: [] as Array<{ year: number; month: number; count: number }> }

    const ym = sql<string>`substr(${contentItems.publishedAt}, 1, 7)`
    const rows = await db
      .select({ ym, count: sql<number>`count(*)` })
      .from(contentItems)
      .where(and(
        eq(contentItems.siteId, siteId),
        eq(contentItems.typeId, postType.id),
        eq(contentItems.status, 'published'),
        eq(contentItems.visibility, 'public'),
        isNull(contentItems.sourceItemId),
        isNotNull(contentItems.publishedAt),
      ))
      .groupBy(ym)
      .orderBy(desc(ym))

    const months = rows
      .map((r) => {
        const m = /^(\d{4})-(\d{2})$/.exec(r.ym ?? '')
        if (!m) return null
        return { year: Number(m[1]), month: Number(m[2]), count: Number(r.count) }
      })
      .filter((x): x is { year: number; month: number; count: number } => x !== null)

    return { months }
  })
})
