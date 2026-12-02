import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { ulid } from 'ulid'
import { canvasTemplates } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { requireRole, roleAtLeast } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { created } from '../../../utils/response'

const bodySchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(300).nullable().optional(),
  kind: z.enum(['section', 'global', 'page_template']).default('section'),
  blocks: z.array(z.record(z.string(), z.unknown())).min(1).max(200),
})

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const body = await parseBody(event, bodySchema)
  if (body.kind === 'global' && !roleAtLeast(role, 'editor')) {
    forbidden('Only an editor can create global synced blocks')
  }

  const id = ulid()
  const insert = db.insert(canvasTemplates).values({
    id,
    siteId,
    name: body.name,
    description: body.description || null,
    kind: body.kind,
    blocks: body.blocks,
    createdBy: userId,
  })
  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'create',
    resource: 'canvas_template',
    resourceId: id,
    after: { name: body.name, kind: body.kind, blockCount: body.blocks.length },
  })
  await batchWithAudit(db, [insert], auditInsert)

  return created(event, {
    id,
    name: body.name,
    description: body.description || null,
    kind: body.kind,
    blocks: body.blocks,
  })
})
