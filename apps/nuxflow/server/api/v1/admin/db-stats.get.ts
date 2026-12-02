import { defineEventHandler } from 'h3'
import { requireSuperAdmin } from '../../../utils/permissions'
import { requireControlPlane } from '../../../utils/control-plane'
import { getD1SizeStats, D1_PAID_PLAN_SIZE_CAP_BYTES } from '../../../utils/d1-stats'
import { callPool, poolBindings } from '../../../utils/pools'
import { POOL_PROTOCOL } from '../../../utils/pool-admin'
import { errorMessage } from '../../../utils/errors'
import type { DatabaseStatsResponse, PoolDbStats, SiteSizeStats } from '../../../../shared/lib/super-admin-types'

// Whole-instance size visibility (control plane + any connected member pools).
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  await requireSuperAdmin(event)

  let localStats
  try {
    localStats = await getD1SizeStats(event)
  } catch (err) {
    console.error('[db-stats] getD1SizeStats failed:', err)
    throw httpError({ status: 500, message: 'Failed to compute database size stats — see server logs for which query failed.' })
  }

  const sites: SiteSizeStats[] = localStats.sites.map(s => ({ ...s, poolId: null }))
  let approxDatabaseSizeBytes = localStats.approxDatabaseSizeBytes
  const poolErrors: Array<{ pool: string; error: string }> = []
  const poolStats: PoolDbStats[] = [{
    poolId: null,
    label: 'Control plane',
    approxDatabaseSizeBytes: localStats.approxDatabaseSizeBytes,
    siteCount: localStats.sites.length,
    capBytes: D1_PAID_PLAN_SIZE_CAP_BYTES,
  }]

  const pools = poolBindings(event)
  if (pools.length) {
    const results = await Promise.all(pools.map(async ({ binding, stub }) => {
      const poolLabel = binding.replace(/^POOL_/, '').toLowerCase().replace(/_/g, '-')
      if (typeof stub.dbStats !== 'function') {
        return { pool: poolLabel, stats: null, error: 'Pool is running an older release without database stats.' }
      }
      try {
        const stats = await callPool(stub.dbStats({ protocol: POOL_PROTOCOL }), binding, 20_000)
        return { pool: poolLabel, stats, error: null }
      } catch (err) {
        return { pool: poolLabel, stats: null, error: errorMessage(err, `Couldn't reach ${binding}`) }
      }
    }))
    for (const r of results) {
      if (r.error || !r.stats) {
        poolErrors.push({ pool: r.pool, error: r.error ?? 'Unknown error' })
        continue
      }
      approxDatabaseSizeBytes += r.stats.approxDatabaseSizeBytes
      poolStats.push({
        poolId: r.pool,
        label: r.pool,
        approxDatabaseSizeBytes: r.stats.approxDatabaseSizeBytes,
        siteCount: r.stats.sites.length,
        capBytes: D1_PAID_PLAN_SIZE_CAP_BYTES,
      })
      for (const s of r.stats.sites) {
        sites.push({ ...s, poolId: r.pool })
      }
    }
    sites.sort((a, b) => b.approxTotalBytes - a.approxTotalBytes)
  }

  return {
    approxDatabaseSizeBytes,
    sites,
    paidPlanSizeCapBytes: D1_PAID_PLAN_SIZE_CAP_BYTES,
    pools: poolStats,
    ...(poolErrors.length ? { poolErrors } : {}),
  } satisfies DatabaseStatsResponse
})
