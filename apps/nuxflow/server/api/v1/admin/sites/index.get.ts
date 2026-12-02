import { defineEventHandler } from 'h3'
import { useDb } from '../../../../utils/db'
import { requireSuperAdmin } from '../../../../utils/permissions'
import { requireControlPlane } from '../../../../utils/control-plane'
import { describePools } from '../../../../utils/pools'
import { listAllSites } from '../../../../utils/pool-sites'
import { attachSiteOwnersAndBilling } from '../../../../utils/hosting-customers'
import type { AdminSitesResponse } from '../../../../../shared/lib/admin-site-types'

/**
 * Super Admin → Sites: this Worker's sites, plus every member pool's (utils/pool-sites.ts),
 * enriched with each site's owner and hosting billing state, and the pools a new site can be
 * created in.
 */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  await requireSuperAdmin(event)
  const [{ sites: rawSites, unreachablePools }, pools] = await Promise.all([listAllSites(event), describePools(event)])
  const sites = await attachSiteOwnersAndBilling(useDb(event), rawSites)
  return {
    sites,
    unreachablePools,
    pools: pools.filter(p => !p.error && p.status?.poolId).map(p => p.status!.poolId!),
  } satisfies AdminSitesResponse
})
