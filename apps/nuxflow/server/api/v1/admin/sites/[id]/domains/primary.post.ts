import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { requireSuperAdmin } from '../../../../../../utils/permissions'
import { requireControlPlane } from '../../../../../../utils/control-plane'
import { adminDomainContext, domainPanel, logDomainChange, makeMainDomain } from '../../../../../../utils/hosting-domains'

const bodySchema = z.object({ hostname: z.string().min(1).max(253) })

/** Super Admin → Sites → Domains: makes a connected address the site's main domain. */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  const { userId } = await requireSuperAdmin(event)
  const id = getRouterParam(event, 'id')!
  const { hostname } = await parseBody(event, bodySchema)
  const { ctx, site } = await adminDomainContext(event, id)
  await makeMainDomain(ctx, site, hostname)
  await logDomainChange(ctx, event, site, userId, 'update', hostname)
  return domainPanel(ctx, { ...site, domain: hostname })
})
