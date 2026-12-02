import { defineEventHandler } from 'h3'
import { and, asc, count, isNotNull, isNull, or, inArray } from 'drizzle-orm'
import { hostingPlans, sites } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { requireSuperAdmin } from '../../../../utils/permissions'
import { requireControlPlane } from '../../../../utils/control-plane'
import { requireHostingPlatform } from '../../../../utils/hosting-platform'
import { callPool, poolBindings } from '../../../../utils/pools'
import type { AdminHostingPlan } from '../../../../../shared/lib/super-admin-types'

/**
 * Every hosting plan, with how many sites are on each — this Worker's own sites plus
 * every connected pool's (pools keep a copy of the plans, same ids). A pool that doesn't
 * answer is named in `unreachablePools`, so the page can say the counts are short.
 */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  await requireSuperAdmin(event)
  await requireHostingPlatform(event)
  const db = useDb(event)
  const [plans, counts] = await Promise.all([
    db.select().from(hostingPlans).orderBy(asc(hostingPlans.sortOrder), asc(hostingPlans.name)),
    db.select({ planId: sites.hostingPlanId, n: count() }).from(sites)
      // A copy being written or waiting to be purged after a move isn't a live site.
      .where(and(isNotNull(sites.hostingPlanId), or(isNull(sites.moveState), inArray(sites.moveState, ['outgoing']))))
      .groupBy(sites.hostingPlanId),
  ])
  const sitesByPlan = new Map<string, number>(counts.map(c => [c.planId!, c.n]))

  const unreachablePools: string[] = []
  await Promise.all(poolBindings(event).map(async ({ binding, stub }) => {
    try {
      // listSites() already leaves out copies that aren't live.
      for (const s of await callPool(stub.listSites(), binding)) {
        if (s.hostingPlanId) sitesByPlan.set(s.hostingPlanId, (sitesByPlan.get(s.hostingPlanId) ?? 0) + 1)
      }
    } catch (err) {
      console.error(`[plans] Couldn't count ${binding}'s sites:`, err)
      unreachablePools.push(binding)
    }
  }))

  return {
    plans: plans.map(p => ({ ...p, siteCount: sitesByPlan.get(p.id) ?? 0 })) satisfies AdminHostingPlan[],
    unreachablePools,
  }
})
