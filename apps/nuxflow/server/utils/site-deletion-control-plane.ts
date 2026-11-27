import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { sites } from '@nuxflow/db/schema'
import { useDb } from './db'
import { deleteSiteCompletely, deleteUnneededAccounts, type SiteDeletionResult } from './site-deletion'
import { cancelHostingForDeletedSite } from './hosting-billing'
import { sitePool } from './pool-sites'
import { syncSiteDirectory } from './site-directory'
import { POOL_PROTOCOL } from './pool-admin'
import { callPool } from './pools'
import { removePoolSiteDomains } from './hosting-domains'
import { assertSiteNotMoving } from './site-move-job'
import { writeAuditLog } from './audit'
import { httpError } from './response'

/**
 * Deletes a site from the control plane — whether it lives in this Worker's D1 or in a
 * member pool. Used by DELETE /api/v1/admin/sites/:id and the nightly ended-site retention
 * task (server/scheduled/prune-ended-sites.ts). Returns null when the site wasn't found.
 */
export async function deleteSiteFromControlPlane(
  event: H3Event,
  siteId: string,
  actorUserId: string | null,
  opts: { skipSync?: boolean } = {},
): Promise<SiteDeletionResult | null> {
  await assertSiteNotMoving(useDb(event), siteId)

  const [local] = await useDb(event).select({ id: sites.id }).from(sites).where(eq(sites.id, siteId)).limit(1)
  if (local) return deleteSiteCompletely(event, siteId, actorUserId)

  // A site in a member pool is deleted there, by the same code (utils/pool-sites.ts), and
  // its addresses stop routing to the pool.
  const pool = await sitePool(event, siteId)
  if (!pool) return null
  // First the steps that can refuse (its members' paid subscriptions, a move), so a refusal
  // leaves everything as it was. Pools from before protocol 2 don't have this step.
  const { protocol } = await callPool(pool.stub.status(), `pool ${pool.poolId}`)
  if (protocol >= 2) {
    const prepared = await callPool(pool.stub.prepareSiteDeletion({ protocol: POOL_PROTOCOL, siteId }), `pool ${pool.poolId}`)
    if (!prepared.ok) httpError({ status: prepared.error.statusCode, message: prepared.error.message, data: prepared.error.data })
  }
  // Its hosting subscription lives here, not in the pool: stop the billing next (refuses
  // if Stripe can't be reached), as deleteSiteCompletely() does for this Worker's own sites.
  await cancelHostingForDeletedSite(event, siteId)
  // The pool can't reach Cloudflare, so the site's own domains are removed from it here.
  const leftoverDomains = await removePoolSiteDomains(event, pool.poolId, siteId)
  const result = await callPool(pool.stub.deleteSite({ protocol: POOL_PROTOCOL, siteId, actorUserId }), `pool ${pool.poolId}`)
  if (!opts.skipSync) await syncSiteDirectory(event)
  // The pool erased its copies of the site's people; their accounts are here, and go too
  // when nothing else needs them (as for this Worker's own sites).
  if (result.people) await deleteUnneededAccounts(event, siteId, result.people)
  // The pool can't write this: its audit log goes with the site.
  await writeAuditLog(event, actorUserId, {
    action: 'delete',
    resource: 'site',
    resourceId: siteId,
    after: { poolId: pool.poolId, failedMediaDeletes: result.failedMediaDeletes, leftoverDomains },
  })
  return { failedMediaDeletes: result.failedMediaDeletes, leftoverDomains }
}
