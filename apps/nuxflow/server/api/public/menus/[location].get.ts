import { useDb } from '../../../utils/db'
import { menus } from '@nuxflow/db/schema'
import { and, desc, eq } from 'drizzle-orm'
import { withEdgeCache } from '../../../utils/edge-cache'
import { notFound } from '../../../utils/response'
import { resolvePublicMenuLinks } from '../../../utils/menus'
import type { MenuItem } from '../../../../shared/lib/menu-types'

const CACHE_MAX_AGE = 300

export default defineEventHandler(async (event) => {
  const siteId = event.context.siteId
  if (!siteId) notFound()

  const db = useDb(event)
  const location = getRouterParam(event, 'location')!

  // Cached at the edge; a menu change purges its location (purgeMenuLocations), and a
  // page rename or unpublish starts a new cache version for the site (purgeContentCache).
  setHeader(event, 'Cache-Control', `public, max-age=${CACHE_MAX_AGE}, stale-while-revalidate=3600`)

  return withEdgeCache(event, CACHE_MAX_AGE, async () => {
    // Newest first: one menu per location is kept on save, but older data may have two.
    const menu = await db.query.menus.findFirst({
      where: and(eq(menus.siteId, siteId), eq(menus.location, location)),
      columns: { id: true, name: true, items: true },
      orderBy: [desc(menus.updatedAt)],
    })
    if (!menu) return null
    return { ...menu, items: await resolvePublicMenuLinks(db, siteId, (menu.items ?? []) as MenuItem[]) }
  })
})
