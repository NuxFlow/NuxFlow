import { defineEventHandler, getRouterParam } from 'h3'
import { requireSuperAdmin } from '../../../../../../utils/permissions'
import { requireControlPlane } from '../../../../../../utils/control-plane'
import { adminDomainContext, domainPanel } from '../../../../../../utils/hosting-domains'

/** Super Admin → Sites → Domains: lists a site's main and extra addresses. */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  await requireSuperAdmin(event)
  const id = getRouterParam(event, 'id')!
  const { ctx, site } = await adminDomainContext(event, id)
  return domainPanel(ctx, site)
})
