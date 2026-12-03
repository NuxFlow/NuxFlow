import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../../utils/db'
import { requireSuperAdmin } from '../../../../utils/permissions'
import { requireControlPlane } from '../../../../utils/control-plane'
import { requireHostingPlatform } from '../../../../utils/hosting-platform'
import { parseBody } from '../../../../utils/validate'
import { getPoolCapacityConfig, setPoolCapacityConfig } from '../../../../utils/pools'
import { eventForSite, getPrimarySite } from '../../../../utils/site-info'
import { notFound } from '../../../../utils/response'
import { writeAuditLog } from '../../../../utils/audit'

const bodySchema = z.object({
  poolId: z.string().trim().min(1).max(64),
  maxSites: z.number().int().min(1).max(10_000).nullable().optional(),
  draining: z.boolean().optional(),
})

/** Updates per-pool capacity limit and draining flag (Super Admin → Pools). */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  const { userId } = await requireSuperAdmin(event)
  await requireHostingPlatform(event)
  const body = await parseBody(event, bodySchema)
  const db = useDb(event)
  const primary = await getPrimarySite(event)
  if (!primary) throw notFound('Primary site not found')

  const config = await getPoolCapacityConfig(db)
  const prev = config[body.poolId] ?? {}
  config[body.poolId] = {
    maxSites: body.maxSites !== undefined ? body.maxSites : (prev.maxSites ?? null),
    draining: body.draining !== undefined ? body.draining : (prev.draining ?? false),
  }
  const primaryEvent = eventForSite(event, primary.id)
  await setPoolCapacityConfig(primaryEvent, config)
  // Platform settings live on the primary site, so the record does too.
  await writeAuditLog(primaryEvent, userId, { action: 'update', resource: 'pool', resourceId: body.poolId, before: prev, after: config[body.poolId] })
  return { ok: true, capacity: config }
})
