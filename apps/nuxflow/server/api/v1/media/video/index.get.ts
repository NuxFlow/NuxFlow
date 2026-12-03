import { defineEventHandler, getQuery, setHeader } from 'h3'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { videoAssets } from '@nuxflow/db/schema'
import { and, desc, eq } from 'drizzle-orm'
import { parsePagination } from '../../../../utils/pagination'
import { requireSiteId } from '../../../../utils/site-context'
import { withAdminPlayback } from '../../../../utils/stream'
import { likeContains } from '../../../../utils/db-helpers'

export default defineEventHandler(async (event) => {
  await requireRole(event, 'viewer')
  const siteId = requireSiteId(event)
  const db = useDb(event)

  // A page at a time (every row gets a signed playback link, so not all at once), and
  // found by title (escaped LIKE — %, _ and \ are literal).
  const query = getQuery(event)
  const { limit, offset } = parsePagination(query, 100, 100)
  const q = typeof query.q === 'string' ? query.q.trim().slice(0, 200) : ''
  const list = await db.select()
    .from(videoAssets)
    .where(and(eq(videoAssets.siteId, siteId), q ? likeContains(videoAssets.title, q) : undefined))
    .orderBy(desc(videoAssets.createdAt))
    .limit(limit)
    .offset(offset)

  // Signed links expire, so this list is never cached by the browser.
  setHeader(event, 'Cache-Control', 'private, no-store')
  return Promise.all(list.map(row => withAdminPlayback(event, siteId, row)))
})
