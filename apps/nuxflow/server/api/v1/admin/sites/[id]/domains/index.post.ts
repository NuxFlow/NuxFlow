import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { requireSuperAdmin } from '../../../../../../utils/permissions'
import { requireControlPlane } from '../../../../../../utils/control-plane'
import { addCustomDomain, adminDomainContext, domainPanel, logDomainChange } from '../../../../../../utils/hosting-domains'

const bodySchema = z.object({ hostname: z.string().trim().min(3).max(253) })

/** Super Admin → Sites → Domains: connects a custom domain to any site (no subscription needed). */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  const { userId } = await requireSuperAdmin(event)
  const id = getRouterParam(event, 'id')!
  const { hostname } = await parseBody(event, bodySchema)
  const { ctx, site } = await adminDomainContext(event, id)
  const row = await addCustomDomain(ctx, site, hostname)
  await logDomainChange(ctx, event, site, userId, 'create', row.hostname)
  return domainPanel(ctx, site)
})
