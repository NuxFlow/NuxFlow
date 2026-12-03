import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { isForeignOriginRequest } from '../../utils/csrf'
import { requireRole } from '../../utils/permissions'
import { setAttendance } from '../../utils/bookings-today'
import { writeAuditLog } from '../../utils/audit'
import { forbidden } from '../../utils/response'

const bodySchema = z.object({
  action: z.literal('attendance'),
  kind: z.enum(['event', 'appointment']),
  id: z.string().min(1).max(40),
  attended: z.boolean(),
})

// Ticking people off on the door list. Not under /api (see bookings-today.get.ts), so the
// CSRF middleware doesn't cover it: requests from another site are refused here instead.
export default defineEventHandler(async (event) => {
  if (isForeignOriginRequest(event)) throw forbidden('Bookings can only be changed from this site')
  const { userId } = await requireRole(event, 'editor')
  const body = await parseBody(event, bodySchema)
  const result = await setAttendance(event, body.kind, body.id, body.attended)
  await writeAuditLog(event, userId, {
    action: 'update',
    resource: body.kind === 'event' ? 'event_rsvp' : 'appointments',
    resourceId: body.id,
    after: { attendance: body.attended ? 'attended' : null },
  })
  return result
})
