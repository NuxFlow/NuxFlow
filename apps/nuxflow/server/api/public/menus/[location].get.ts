import { defineEventHandler, getQuery, getRouterParam, setHeader } from 'h3'
import { useReplicaDb } from '../../../utils/db'
import { menus } from '@nuxflow/db/schema'
import { and, desc, eq, isNull } from 'drizzle-orm'
import { isValidLocale } from '../../../../shared/lib/site-locale'
import { withEdgeCache } from '../../../utils/edge-cache'
import { notFound } from '../../../utils/response'
import { resolvePublicMenuLinks } from '../../../utils/menus'
import type { MenuItem } from '../../../../shared/lib/menu-types'

const CACHE_MAX_AGE = 300

export default defineEventHandler(async (event) => {
  const siteId = event.context.siteId
  if (!siteId) notFound()

  const db = useReplicaDb(event)
  const location = getRouterParam(event, 'location')!
  // The page's language (/es/… → es): its own menu if it has one, else the site's.
  const rawLocale = getQuery(event).locale
  const locale = typeof rawLocale === 'string' && isValidLocale(rawLocale) ? rawLocale : null

  // Cached at the edge; a menu change purges its location (purgeMenuLocations), and a
  // page rename or unpublish starts a new cache version for the site (purgeContentCache).
  setHeader(event, 'Cache-Control', `public, max-age=${CACHE_MAX_AGE}, stale-while-revalidate=3600`)

  return withEdgeCache(event, CACHE_MAX_AGE, async () => {
    // Newest first: one menu per location is kept on save, but older data may have two.
    const find = (lang: string | null) => db.query.menus.findFirst({
      where: and(eq(menus.siteId, siteId), eq(menus.location, location), lang ? eq(menus.locale, lang) : isNull(menus.locale)),
      columns: { id: true, name: true, items: true },
      orderBy: [desc(menus.updatedAt)],
    })
    const menu = (locale ? await find(locale) : null) ?? await find(null)
    if (!menu) return null
    return { ...menu, items: await resolvePublicMenuLinks(db, siteId, (menu.items ?? []) as MenuItem[], locale) }
  })
})
