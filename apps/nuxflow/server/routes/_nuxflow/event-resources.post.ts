import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { isForeignOriginRequest } from '../../utils/csrf'
import { requireRole } from '../../utils/permissions'
import { writeAuditLog } from '../../utils/audit'
import { forbidden } from '../../utils/response'
import { createEventResource, deleteEventResource, updateEventResource } from '../../utils/event-resources'
import { EVENT_RESOURCE_LIMITS } from '../../../shared/lib/event-resources'

const fields = {
  name: z.string().trim().min(1, 'Give it a name.').max(EVENT_RESOURCE_LIMITS.name),
  description: z.string().max(EVENT_RESOURCE_LIMITS.description).nullish(),
  // A picture from the media library: https or a site path, never javascript:.
  imageUrl: z.string().max(2048).regex(/^(?:https:\/\/|\/)\S*$/, 'The picture must be an https:// or site address').nullish(),
  capacity: z.number().int().min(1).max(100_000).nullish(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
  isActive: z.boolean().optional(),
}

const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), kind: z.enum(['teacher', 'room']), ...fields }),
  z.object({ action: z.literal('update'), id: z.string().min(1).max(40), ...fields, name: fields.name.optional() }),
  z.object({ action: z.literal('delete'), id: z.string().min(1).max(40) }),
])

// Adding, changing and deleting teachers and rooms. Not under /api (see the GET), so the
// CSRF middleware doesn't cover it: requests from another site are refused here instead.
export default defineEventHandler(async (event) => {
  if (isForeignOriginRequest(event)) throw forbidden('Teachers and rooms can only be changed from this site')
  const { userId } = await requireRole(event, 'editor')
  const body = await parseBody(event, bodySchema)
  if (body.action === 'create') {
    const { action: _a, ...input } = body
    const row = await createEventResource(event, input)
    await writeAuditLog(event, userId, { action: 'create', resource: 'event_resource', resourceId: row.id, after: row })
    return { resource: row }
  }
  if (body.action === 'update') {
    const { action: _a, id, ...input } = body
    const { before, after } = await updateEventResource(event, id, input)
    await writeAuditLog(event, userId, { action: 'update', resource: 'event_resource', resourceId: id, before, after })
    return { resource: after }
  }
  const row = await deleteEventResource(event, body.id)
  await writeAuditLog(event, userId, { action: 'delete', resource: 'event_resource', resourceId: row.id, before: row })
  return { deleted: true }
})
