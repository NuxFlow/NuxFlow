import { defineEventHandler } from 'h3'
import { useDb } from '../../../../utils/db'
import { requireSuperAdmin } from '../../../../utils/permissions'
import { requireHostingPlatform } from '../../../../utils/hosting-platform'
import { requireControlPlane } from '../../../../utils/control-plane'
import { controlPlaneSummary, describePools, getPoolCapacityConfig, releaseSortKey } from '../../../../utils/pools'
import { directoryCounts } from '../../../../utils/site-directory'
import type { PoolsOverview } from '../../../../../shared/lib/pool-types'

/** Super Admin → Pools: this control plane and every member pool bound to it (utils/pools.ts). */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  await requireSuperAdmin(event)
  await requireHostingPlatform(event)

  const db = useDb(event)
  const [controlPlane, pools, routed, capacity] = await Promise.all([controlPlaneSummary(db), describePools(event), directoryCounts(event), getPoolCapacityConfig(db)])
  // The newest release anything here runs, so the page can show who hasn't got it yet.
  const releases = [controlPlane.release, ...pools.map(p => p.status?.release ?? null)].filter((r): r is string => !!r)
  const newestRelease = releases.sort((a, b) => releaseSortKey(b).localeCompare(releaseSortKey(a)))[0] ?? null
  // Addresses the router sends to each pool, by pool id (site-directory.ts).
  return { controlPlane, pools, newestRelease, routed, capacity } satisfies PoolsOverview
})
