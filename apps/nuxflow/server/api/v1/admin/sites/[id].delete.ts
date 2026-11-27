import { defineEventHandler, getRouterParam } from 'h3'
import type { H3Event } from 'h3'
import { requireSuperAdmin } from '../../../../utils/permissions'
import { requireControlPlane } from '../../../../utils/control-plane'
import { deleteSiteFromControlPlane } from '../../../../utils/site-deletion-control-plane'

export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  const { userId } = await requireSuperAdmin(event)
  const id = getRouterParam(event, 'id')!

  if (id === event.context.siteId) {
    throw conflict('Cannot delete the site you are currently viewing. Switch to another domain first.')
  }

  const result = await deleteSiteFromControlPlane(event, id, userId)
  if (!result) throw notFound('Site not found')
  return leftovers(event, result)
})

/** 204 when everything went; otherwise what's left, for the operator to clear by hand. */
function leftovers(event: H3Event, result: { failedMediaDeletes: string[]; leftoverDomains: string[] }) {
  if (!result.failedMediaDeletes.length && !result.leftoverDomains.length) return noContent(event)
  return result
}
