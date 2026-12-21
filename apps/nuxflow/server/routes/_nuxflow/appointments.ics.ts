import { defineEventHandler, setHeader } from 'h3'
import { and, asc, eq, gte, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { buildIcsCalendar } from '@nuxflow/canvas/events'
import { appointments, sites } from '@nuxflow/db/schema'
import { useDb } from '../../utils/db'
import { verifyStaffCalendarToken } from '../../utils/appointments/shared'
import { requireSiteId } from '../../utils/site-context'
import { parseQuery } from '../../utils/validate'
import { notFound } from '../../utils/response'

const querySchema = z.object({ token: z.string().max(128).default('') })

// Subscribable iCal feed of the site's 1-on-1 appointments for staff (Apple Calendar,
// Google Calendar, Outlook). Authenticated by a per-site HMAC token from Admin → Appointments.
export default defineEventHandler(async (event) => {
  const siteId = requireSiteId(event)
  const { token } = parseQuery(event, querySchema)
  if (!(await verifyStaffCalendarToken(event, siteId, token))) throw notFound()

  const db = useDb(event)
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString()
  const [rows, site] = await Promise.all([
    db.query.appointments.findMany({
      where: and(
        eq(appointments.siteId, siteId),
        inArray(appointments.status, ['confirmed', 'requested', 'pending']),
        gte(appointments.endsAt, since),
      ),
      orderBy: [asc(appointments.startsAt)],
      limit: 500,
    }),
    db.query.sites.findFirst({
      where: eq(sites.id, siteId),
      columns: { domain: true, timezone: true, name: true },
    }),
  ])
  if (!site) throw notFound()

  setHeader(event, 'Content-Type', 'text/calendar; charset=utf-8')
  setHeader(event, 'Cache-Control', 'private, max-age=300')
  setHeader(event, 'X-Robots-Tag', 'noindex')
  return buildIcsCalendar({
    domain: site.domain,
    timeZone: site.timezone || 'UTC',
    name: `${site.name} — Appointments`,
    events: rows.map((row) => {
      const details = [
        row.name ? `Client: ${row.name}` : '',
        row.email ? `Email: ${row.email}` : '',
        row.phone ? `Phone: ${row.phone}` : '',
        row.note ? `Note: ${row.note}` : '',
      ].filter(Boolean).join('\n')
      return {
        id: `appointment-${row.id}`,
        title: `${row.serviceName} — ${row.name}${row.status === 'pending' ? ' (pending)' : row.status === 'requested' ? ' (request)' : ''}`,
        description: details || undefined,
        eventStartAt: row.startsAt,
        eventEndAt: row.endsAt,
        eventAllDay: false,
        updatedAt: row.updatedAt,
      }
    }),
  })
})
