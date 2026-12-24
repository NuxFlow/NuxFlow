import { defineEventHandler, getRouterParam } from 'h3'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { requireSiteId } from '../../../../utils/site-context'
import { makeContentHomepage } from '../../../../utils/homepage-switch'

/** Publishes an item as the site's homepage: see server/utils/homepage-switch.ts. */
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  return makeContentHomepage(event, useDb(event), { siteId: requireSiteId(event), itemId: getRouterParam(event, 'id')!, userId })
})
