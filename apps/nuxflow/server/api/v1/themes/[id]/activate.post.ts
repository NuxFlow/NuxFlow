import { defineEventHandler, getRouterParam } from 'h3'
import { useDb } from '../../../../utils/db'
import { requireRoleOrApiKey } from '../../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../../utils/audit'
import { clearActiveThemeCache } from '../../../../utils/theme-cache'
import { getThemeByIdOrThrow } from '../../../../utils/resource-queries'
import { themes } from '@nuxflow/db/schema'
import { eq } from 'drizzle-orm'
import { scopedById } from '../../../../utils/db-helpers'
import { purgeAllPublicPages } from '../../../../utils/edge-cache'
import { waitUntil } from '../../../../utils/cf-env'
import { requireSiteId } from '../../../../utils/site-context'

export default defineEventHandler(async (event) => {
  const { userId } = await requireRoleOrApiKey(event, 'admin', 'manage:themes')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  await getThemeByIdOrThrow(db, siteId, id)

  // Deactivate all, activate target
  const deactivateAll = db.update(themes).set({ isActive: false }).where(eq(themes.siteId, siteId))
  const activateTarget = db.update(themes).set({ isActive: true }).where(scopedById(themes.id, id, themes.siteId, siteId))

  const auditInsert = buildAuditLogInsert(event, userId, { action: 'activate', resource: 'theme', resourceId: id })

  await batchWithAudit(db, [deactivateAll, activateTarget], auditInsert)
  await clearActiveThemeCache(event, siteId)

  // Theme CSS is baked directly into every cached page's <style> block — switching
  // themes needs every currently page-cached page invalidated, not just the isolate
  // cache clearActiveThemeCache() above handles for fresh renders.
  waitUntil(event, purgeAllPublicPages(event, siteId).catch((err) => {
    console.error('[themes] Failed to purge page cache after theme activation:', err)
  }))

  return { success: true }
})
