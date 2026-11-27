import { defineEventHandler, getRouterParam } from 'h3'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { hostingPlans, hostingSubscriptions, sites } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { requireSuperAdmin } from '../../../../utils/permissions'
import { pushPlansToPools } from '../../../../utils/pool-sites'
import { waitUntil } from '../../../../utils/cf-env'
import { requireControlPlane } from '../../../../utils/control-plane'
import { requireHostingPlatform } from '../../../../utils/hosting-platform'
import { writeAuditLog } from '../../../../utils/audit'
import { conflict, noContent, notFound } from '../../../../utils/response'
import { refreshSitesAfterPlanChange } from '../../../../utils/hosting-plans'

/**
 * Deletes a plan. Its sites go back to the built-in unlimited plan — done here because
 * `sites.hosting_plan_id` has no database-level foreign key (see the comment on `sites`).
 */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  const { userId } = await requireSuperAdmin(event)
  await requireHostingPlatform(event)
  const id = getRouterParam(event, 'id')!
  const db = useDb(event)

  const existing = await db.query.hostingPlans.findFirst({ where: eq(hostingPlans.id, id) })
  if (!existing) throw notFound('Plan not found')
  const [paying] = await db.select({ id: hostingSubscriptions.id }).from(hostingSubscriptions)
    .where(and(eq(hostingSubscriptions.planId, id), inArray(hostingSubscriptions.status, ['active', 'trialing', 'past_due', 'paused', 'unpaid'])))
    .limit(1)
  if (paying) throw conflict('Customers are paying for this plan. Move them to another plan in Stripe first, or stop offering it instead (untick "Offer on the sign-up page").')

  const onPlan = await db.select({ id: sites.id }).from(sites).where(eq(sites.hostingPlanId, id))
  await db.batch([
    db.update(sites).set({ hostingPlanId: null, updatedAt: sql`(datetime('now'))` }).where(eq(sites.hostingPlanId, id)),
    db.delete(hostingPlans).where(eq(hostingPlans.id, id)),
  ])
  await refreshSitesAfterPlanChange(event, onPlan.map(s => s.id))
  await writeAuditLog(event, userId, { action: 'delete', resource: 'hosting_plan', resourceId: id, before: existing })
  // Member pools keep a copy of the plans their sites' limits come from (utils/pool-sites.ts).
  waitUntil(event, pushPlansToPools(event).catch(err => console.error('[plans] Sending plans to pools failed:', err)))
  return noContent(event)
})
