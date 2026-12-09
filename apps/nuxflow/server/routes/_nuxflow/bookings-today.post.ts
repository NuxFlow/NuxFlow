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
  // 'attended', 'no_show', or null to clear. `attended` is the older on/off form.
  attendance: z.enum(['attended', 'no_show']).nullable().optional(),
  attended: z.boolean().optional(),
}).refine(b => b.attendance !== undefined || b.attended !== undefined, { message: 'Provide attendance' })

// Ticking people off on the door list. Not under /api (see bookings-today.get.ts), so the
// CSRF middleware doesn't cover it: requests from another site are refused here instead.
export default defineEventHandler(async (event) => {
  if (isForeignOriginRequest(event)) throw forbidden('Bookings can only be changed from this site')
  const { userId } = await requireRole(event, 'editor')
  const body = await parseBody(event, bodySchema)
  const attendance = body.attendance !== undefined ? body.attendance : body.attended ? 'attended' : null
  const result = await setAttendance(event, body.kind, body.id, attendance)
  await writeAuditLog(event, userId, {
    action: 'update',
    resource: body.kind === 'event' ? 'event_rsvp' : 'appointments',
    resourceId: body.id,
    after: { attendance },
  })
  return result
})
