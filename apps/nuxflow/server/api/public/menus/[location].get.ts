import { defineEventHandler, getQuery, getRouterParam, setHeader } from 'h3'
import { useReplicaDb } from '../../../utils/db'
import { menus } from '@nuxflow/db/schema'
import { and, desc, eq, isNull } from 'drizzle-orm'
import { isValidLocale } from '../../../../shared/lib/site-locale'
import { withEdgeCache } from '../../../utils/edge-cache'
import { notFound } from '../../../utils/response'
import { MENU_LOCATIONS, resolvePublicMenuLinks } from '../../../utils/menus'
import type { MenuItem } from '../../../../shared/lib/menu-types'

const CACHE_MAX_AGE = 300
const MENU_ID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/

export default defineEventHandler(async (event) => {
  const siteId = event.context.siteId
  if (!siteId) notFound()

  const db = useReplicaDb(event)
  // A place (header, footer, sidebar), or a menu's id: the Links block shows any menu in a page.
  const location = getRouterParam(event, 'location')!
  const byId = !(MENU_LOCATIONS as readonly string[]).includes(location)
  if (byId && !MENU_ID_RE.test(location)) notFound()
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
    const menu = byId
      ? await db.query.menus.findFirst({ where: and(eq(menus.siteId, siteId), eq(menus.id, location)), columns: { id: true, name: true, items: true } })
      : (locale ? await find(locale) : null) ?? await find(null)
    if (!menu) return null
    return { ...menu, items: await resolvePublicMenuLinks(db, siteId, (menu.items ?? []) as MenuItem[], locale) }
  })
})
