import { defineEventHandler, getRouterParam } from 'h3'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../../utils/audit'
import { getDynamicPluginByIdOrThrow } from '../../../../utils/resource-queries'
import { dynamicPlugins } from '@nuxflow/db/schema'
import { scopedById } from '../../../../utils/db-helpers'
import { purgeEdgeCache, purgeAllPublicPages } from '../../../../utils/edge-cache'
import { requireSiteId } from '../../../../utils/site-context'
import { releasePluginLayoutRegions } from '../../../../utils/plugin-settings'

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  await getDynamicPluginByIdOrThrow(db, siteId, id)

  const update = db.update(dynamicPlugins)
    .set({ isActive: false })
    .where(scopedById(dynamicPlugins.id, id, dynamicPlugins.siteId, siteId))

  const auditInsert = buildAuditLogInsert(event, userId, { action: 'disable', resource: 'dynamic_plugin', resourceId: id })
  await batchWithAudit(db, [update], auditInsert)

  // A disabled plugin's bundle route (_nuxflow/plugin-bundle/[id].ts) must 404 on the
  // very next request, not keep serving an edge-cached copy for up to its 1h TTL.
  // Also purge GET /api/public/site: its cached `hasPlugins` flag reflects active+client
  // plugins, so disabling the site's last one must not leave a stale `true` behind (that
  // would only cost a redundant, harmless client fetch — but a stale `false` after
  // *enabling* is the direction that actually breaks something, see enable.post.ts).
  // Its blocks can't stay in the header/footer regions; every cached page shows them.
  if (await releasePluginLayoutRegions(event, id)) await purgeAllPublicPages(event, siteId)
  await purgeEdgeCache(event, [`/_nuxflow/plugin-bundle/${id}`, '/api/public/dynamic-plugins', '/api/public/site'])

  return { success: true }
})
