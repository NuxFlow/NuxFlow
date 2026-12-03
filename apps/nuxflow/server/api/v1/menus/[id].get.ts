import { defineEventHandler, getRouterParam } from 'h3'
import { useDb } from '../../../utils/db'
import { requireAuth } from '../../../utils/permissions'
import { getMenuByIdOrThrow } from '../../../utils/resource-queries'
import { requireSiteId } from '../../../utils/site-context'
import { menuPageInfo } from '../../../utils/menu-pages'
import type { AdminMenuDetail } from '../../../../shared/lib/menu-types'

export default defineEventHandler(async (event) => {
  await requireAuth(event)
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const menu = await getMenuByIdOrThrow(db, siteId, id)
  // The editor shows each page link's current address and whether the site hides it.
  const pages = await menuPageInfo(db, siteId, (menu.items ?? []) as unknown[])
  return { id: menu.id, name: menu.name, location: menu.location, locale: menu.locale, items: menu.items, updatedAt: menu.updatedAt, pages } satisfies AdminMenuDetail
})
