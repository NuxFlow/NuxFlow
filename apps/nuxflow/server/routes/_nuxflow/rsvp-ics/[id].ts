import { defineEventHandler, getRouterParam, setHeader } from 'h3'
import { z } from 'zod'
import { rsvpCalendarFile } from '../../../utils/event-rsvp/emails'
import { parseQuery } from '../../../utils/validate'
import { notFound } from '../../../utils/response'

const querySchema = z.object({ token: z.string().max(128).default('') })

// One event booking's "Add to my calendar" file, linked from its emails. The link carries an
// HMAC of the booking (server/utils/event-rsvp.ts), so nobody else's can be fetched, and it
// works for members-only events, unlike the public /_nuxflow/event-ics/<id>.
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const { token } = parseQuery(event, querySchema)
  const file = await rsvpCalendarFile(event, id, token)
  if (file === null) throw notFound()
  setHeader(event, 'Content-Type', 'text/calendar; charset=utf-8')
  setHeader(event, 'Content-Disposition', 'attachment; filename="event.ics"')
  setHeader(event, 'Cache-Control', 'private, no-store')
  setHeader(event, 'X-Robots-Tag', 'noindex')
  return file
})
