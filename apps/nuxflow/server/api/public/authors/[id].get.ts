import { defineEventHandler, getQuery, getRouterParam, setHeader } from 'h3'
import { and, eq } from 'drizzle-orm'
import { contentItems, contentTypes, users } from '@nuxflow/db/schema'
import { useReplicaDb } from '../../../utils/db'
import { withEdgeCache } from '../../../utils/edge-cache'
import { parsePagination } from '../../../utils/pagination'
import { listPublicItems } from '../../../utils/taxonomy'
import { requireSiteId } from '../../../utils/site-context'

const CACHE_MAX_AGE = 300

/**
 * Public author archive page data: returns an author's public profile (name, avatar, bio,
 * website) and their paginated published public posts on this site. 404s if the user has
 * no published public posts on this site (prevents leaking users from other sites).
 */
export default defineEventHandler(async (event) => {
  const db = useReplicaDb(event)
  const siteId = requireSiteId(event)
  const authorId = getRouterParam(event, 'id')!
  const { page, perPage: limit, offset } = parsePagination(getQuery(event), 10, 50)

  setHeader(event, 'Cache-Control', `public, max-age=${CACHE_MAX_AGE}, stale-while-revalidate=3600`)

  return withEdgeCache(event, CACHE_MAX_AGE, async () => {
    const postType = await db.query.contentTypes.findFirst({
      where: and(eq(contentTypes.siteId, siteId), eq(contentTypes.slug, 'post')),
      columns: { id: true },
    })
    if (!postType) throw notFound('Author not found')

    const result = await listPublicItems(
      db,
      siteId,
      and(eq(contentItems.typeId, postType.id), eq(contentItems.authorId, authorId)),
      { limit, offset },
    )
    if (result.total === 0) throw notFound('Author not found')

    const author = await db.query.users.findFirst({
      where: eq(users.id, authorId),
      columns: { id: true, name: true, image: true, bio: true, website: true },
    })
    if (!author) throw notFound('Author not found')

    return {
      author,
      posts: result.items,
      total: result.total,
      page,
      limit,
      totalPages: Math.ceil(result.total / limit),
    }
  })
})
