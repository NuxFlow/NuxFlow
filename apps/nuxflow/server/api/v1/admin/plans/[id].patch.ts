import { defineEventHandler, getRouterParam } from 'h3'
import { eq, sql } from 'drizzle-orm'
import { hostingPlans, sites } from '@nuxflow/db/schema'
import { PLAN_FEATURES } from '../../../../../shared/lib/hosting-plan-limits'
import { useDb } from '../../../../utils/db'
import { requireSuperAdmin } from '../../../../utils/permissions'
import { pushPlansToPools } from '../../../../utils/pool-sites'
import { waitUntil } from '../../../../utils/cf-env'
import { requireControlPlane } from '../../../../utils/control-plane'
import { requireHostingPlatform } from '../../../../utils/hosting-platform'
import { writeAuditLog } from '../../../../utils/audit'
import { notFound } from '../../../../utils/response'
import { planBodySchema } from '../../../../utils/hosting-plan-schema'
import { clearHostingPlanCache, refreshSitesAfterPlanChange } from '../../../../utils/hosting-plans'
import { syncPlanToStripe } from '../../../../utils/hosting-billing'

/** Changes take effect within a minute on every isolate (the plan cache's lifetime). */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  const { userId } = await requireSuperAdmin(event)
  await requireHostingPlatform(event)
  const id = getRouterParam(event, 'id')!
  const body = await parseBody(event, planBodySchema.partial())
  const db = useDb(event)

  const existing = await db.query.hostingPlans.findFirst({ where: eq(hostingPlans.id, id) })
  if (!existing) throw notFound('Plan not found')

  const stripeIds = await syncPlanToStripe(event, existing, { ...existing, ...body })
  const [plan] = await db.update(hostingPlans)
    .set({ ...body, ...stripeIds, updatedAt: sql`(datetime('now'))` })
    .where(eq(hostingPlans.id, id))
    .returning()
  clearHostingPlanCache()
  // A yes/no feature or module entitlement is baked into cached public JSON / admin access — clear theirs.
  const featuresChanged = PLAN_FEATURES.some(f => body[f.column] !== undefined && body[f.column] !== existing[f.column])
    || (body.allowedFeatures !== undefined && JSON.stringify(body.allowedFeatures) !== JSON.stringify(existing.allowedFeatures))
  if (featuresChanged) {
    const onPlan = await db.select({ id: sites.id }).from(sites).where(eq(sites.hostingPlanId, id))
    await refreshSitesAfterPlanChange(event, onPlan.map(s => s.id))
  }
  await writeAuditLog(event, userId, { action: 'update', resource: 'hosting_plan', resourceId: id, before: existing, after: body })
  // Member pools keep a copy of the plans their sites' limits come from (utils/pool-sites.ts).
  waitUntil(event, pushPlansToPools(event).catch(err => console.error('[plans] Sending plans to pools failed:', err)))
  return plan
})
