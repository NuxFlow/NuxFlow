import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { and, eq, sql } from 'drizzle-orm'
import { canvasTemplates } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { requireRole, roleAtLeast } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { purgeAllPublicPages } from '../../../utils/edge-cache'

const bodySchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(300).nullable().optional(),
  blocks: z.array(z.record(z.string(), z.unknown())).min(1).max(200).optional(),
})

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const body = await parseBody(event, bodySchema)

  const [existing] = await db.select()
    .from(canvasTemplates)
    .where(and(eq(canvasTemplates.id, id), eq(canvasTemplates.siteId, siteId)))
    .limit(1)
  if (!existing) throw notFound('Template not found')
  if (existing.kind === 'global' && !roleAtLeast(role, 'editor')) {
    forbidden('Only an editor can update global synced blocks')
  }
  if (!roleAtLeast(role, 'editor') && existing.createdBy !== userId) {
    forbidden('Only an editor can update templates created by someone else')
  }

  const updateSet = {
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.description !== undefined ? { description: body.description } : {}),
    ...(body.blocks !== undefined ? { blocks: body.blocks } : {}),
    updatedAt: sql`(datetime('now'))`,
  }

  const update = db.update(canvasTemplates)
    .set(updateSet)
    .where(and(eq(canvasTemplates.id, id), eq(canvasTemplates.siteId, siteId)))
  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'update',
    resource: 'canvas_template',
    resourceId: id,
    before: { name: existing.name, kind: existing.kind },
    after: { name: body.name ?? existing.name, kind: existing.kind },
  })
  await batchWithAudit(db, [update], auditInsert)

  // Updating a global/synced block affects every published page that references it.
  if (existing.kind === 'global' && body.blocks !== undefined) {
    await purgeAllPublicPages(event, siteId).catch(() => {})
  }

  return {
    id,
    name: body.name ?? existing.name,
    description: body.description !== undefined ? body.description : existing.description,
    kind: existing.kind,
    blocks: body.blocks ?? existing.blocks,
  }
})
