import { defineEventHandler, getRouterParam } from 'h3'
import { and, eq } from 'drizzle-orm'
import { canvasTemplates } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { requireRole, roleAtLeast } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { purgeAllPublicPages } from '../../../utils/edge-cache'

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const [existing] = await db.select()
    .from(canvasTemplates)
    .where(and(eq(canvasTemplates.id, id), eq(canvasTemplates.siteId, siteId)))
    .limit(1)
  if (!existing) throw notFound('Template not found')
  if (existing.kind === 'global' && !roleAtLeast(role, 'editor')) {
    forbidden('Only an editor can delete global synced blocks')
  }
  if (!roleAtLeast(role, 'editor') && existing.createdBy !== userId) {
    forbidden('Only an editor can delete templates created by someone else')
  }

  const del = db.delete(canvasTemplates).where(and(eq(canvasTemplates.id, id), eq(canvasTemplates.siteId, siteId)))
  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'delete',
    resource: 'canvas_template',
    resourceId: id,
    before: { name: existing.name, kind: existing.kind },
  })
  await batchWithAudit(db, [del], auditInsert)

  if (existing.kind === 'global') {
    await purgeAllPublicPages(event, siteId).catch(() => {})
  }

  return noContent(event)
})
