import { defineEventHandler } from 'h3'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { clearActiveThemeCache } from '../../../utils/theme-cache'
import { themes } from '@nuxflow/db/schema'
import { eq } from 'drizzle-orm'
import { purgeAllPublicPages } from '../../../utils/edge-cache'
import { waitUntil } from '../../../utils/cf-env'
import { requireSiteId } from '../../../utils/site-context'

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)

  const deactivateAll = db.update(themes).set({ isActive: false }).where(eq(themes.siteId, siteId))

  const auditInsert = buildAuditLogInsert(event, userId, { action: 'reset', resource: 'theme', resourceId: 'default' })

  await batchWithAudit(db, [deactivateAll], auditInsert)
  await clearActiveThemeCache(event, siteId)

  waitUntil(event, purgeAllPublicPages(event, siteId).catch((err) => {
    console.error('[themes] Failed to purge page cache after theme reset:', err)
  }))

  return { success: true }
})
