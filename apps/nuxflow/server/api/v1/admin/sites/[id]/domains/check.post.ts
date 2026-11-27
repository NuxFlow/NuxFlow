import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { requireSuperAdmin } from '../../../../../../utils/permissions'
import { requireControlPlane } from '../../../../../../utils/control-plane'
import { adminDomainContext, domainPanel, domainStore, refreshCustomDomain } from '../../../../../../utils/hosting-domains'
import { httpError } from '../../../../../../utils/response'

const bodySchema = z.object({ hostname: z.string().min(1).max(253) })

/** Super Admin → Sites → Domains: re-checks a custom domain's status with Cloudflare. */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  await requireSuperAdmin(event)
  const id = getRouterParam(event, 'id')!
  const { hostname } = await parseBody(event, bodySchema)
  const { ctx, site } = await adminDomainContext(event, id)
  const store = domainStore(ctx.primaryEvent, site)
  const row = (await store.rows()).find(r => r.hostname === hostname)
  if (!row) throw notFound("That address isn't connected to this site.")
  try {
    await refreshCustomDomain(ctx, store, row, site.name)
  }
  catch (err) {
    throw httpError({ status: 502, message: `Couldn't reach Cloudflare: ${(err as Error).message}` })
  }
  return domainPanel(ctx, site)
})
