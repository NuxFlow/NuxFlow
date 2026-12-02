import { defineEventHandler } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { requireSuperAdmin } from '../../../utils/permissions'
import { requireControlPlane } from '../../../utils/control-plane'
import { parseQuery } from '../../../utils/validate'
import { parsePagination } from '../../../utils/pagination'
import { getEmailBinding } from '../../../utils/cf-env'
import { queryLocalEmailUsage } from '../../../utils/email-usage'
import { callPool, poolBindings } from '../../../utils/pools'
import { POOL_PROTOCOL } from '../../../utils/pool-admin'
import { errorMessage } from '../../../utils/errors'
import type { EmailFailure, EmailLogEntry, EmailUsageReport, SiteEmailUsage } from '../../../../shared/lib/super-admin-types'

const querySchema = z.object({
  status: z.enum(['all', 'sent', 'failed']).default('all'),
  siteId: z.string().max(64).optional(),
  q: z.string().max(200).optional(),
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
})

/**
 * Outbound email across every site — control plane plus any connected member pools.
 */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  await requireSuperAdmin(event)
  const db = useDb(event)
  const query = parseQuery(event, querySchema)
  const { page, limit, offset } = parsePagination(query, 50, 100)
  const pools = poolBindings(event)

  // When pools are connected we fetch up to `offset + limit` from each DB so cross-pool
  // chronological pagination stays accurate across the merged stream.
  const fetchLimit = pools.length ? Math.min(offset + limit, 1000) : limit
  const fetchOffset = pools.length ? 0 : offset

  const [local, poolResults] = await Promise.all([
    queryLocalEmailUsage(db, {
      status: query.status,
      siteId: query.siteId,
      q: query.q,
      limit: fetchLimit,
      offset: fetchOffset,
    }),
    Promise.all(pools.map(async ({ binding, stub }) => {
      const poolLabel = binding.replace(/^POOL_/, '').toLowerCase().replace(/_/g, '-')
      if (typeof stub.emailUsage !== 'function') {
        return { pool: poolLabel, data: null, error: 'Pool is running an older release without email log support.' }
      }
      try {
        const data = await callPool(stub.emailUsage({
          protocol: POOL_PROTOCOL,
          status: query.status,
          siteId: query.siteId,
          q: query.q,
          limit: fetchLimit,
          offset: 0,
        }), binding)
        return { pool: poolLabel, data, error: null }
      } catch (err) {
        return { pool: poolLabel, data: null, error: errorMessage(err, `Couldn't reach ${binding}`) }
      }
    })),
  ])

  const sitesList: SiteEmailUsage[] = local.sites.map(s => ({ ...s, poolId: null }))
  const failures: EmailFailure[] = local.recentFailures.map(f => ({ ...f, poolId: null }))
  const allLogs: EmailLogEntry[] = local.logs.map(l => ({ ...l, poolId: null }))
  let total = local.total
  const poolErrors: Array<{ pool: string; error: string }> = []

  for (const r of poolResults) {
    if (r.error || !r.data) {
      poolErrors.push({ pool: r.pool, error: r.error ?? 'Unknown error' })
      continue
    }
    total += r.data.total
    for (const s of r.data.sites) sitesList.push({ ...s, poolId: r.pool })
    for (const f of r.data.recentFailures) failures.push({ ...f, poolId: r.pool })
    for (const l of r.data.logs) allLogs.push({ ...l, poolId: r.pool })
  }

  sitesList.sort((a, b) => (b.sent30d + b.failed30d) - (a.sent30d + a.failed30d))
  failures.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  allLogs.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))

  const pagedLogs = pools.length ? allLogs.slice(offset, offset + limit) : allLogs

  return {
    sites: sitesList,
    recentFailures: failures.slice(0, 50),
    logs: pagedLogs,
    total,
    page,
    limit,
    sendingBindingPresent: !!getEmailBinding(event),
    inboundEmailDomain: String(useRuntimeConfig().inboundEmailDomain ?? '') || null,
    ...(poolErrors.length ? { poolErrors } : {}),
  } satisfies EmailUsageReport
})
