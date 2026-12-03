import { defineEventHandler, setHeader } from 'h3'
import { z } from 'zod'
import { requireRole } from '../../utils/permissions'
import { listBookingsForDay } from '../../utils/bookings-today'

// Admin → Today's bookings (server/utils/bookings-today.ts). Not under /api: one more typed
// API route address tips `nuxt typecheck` into TS2589, and non-/api routes aren't typed.
const querySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().catch(undefined),
})

export default defineEventHandler(async (event) => {
  // People's names, emails and phone numbers: the same floor as the attendee and appointment lists.
  await requireRole(event, 'editor')
  const q = parseQuery(event, querySchema)
  setHeader(event, 'Cache-Control', 'private, no-store')
  return listBookingsForDay(event, q.date)
})
