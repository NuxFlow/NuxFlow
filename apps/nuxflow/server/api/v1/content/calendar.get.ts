import { defineEventHandler } from 'h3'
import { useDb } from '../../../utils/db'
import { canEditContentItem, requireRole, roleAtLeast } from '../../../utils/permissions'
import { parseQuery } from '../../../utils/validate'
import { appointments, contentItems, contentTypes } from '@nuxflow/db/schema'
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, or } from 'drizzle-orm'
import { z } from 'zod'
import { addDays, eventDayRange, floatingDate, occurrencesBetween, utcToZoned } from '@nuxflow/canvas/events'
import { lastEventDate } from '../../../utils/event-feed'
import { requireSiteId } from '../../../utils/site-context'
import { getSiteInfo } from '../../../utils/site-info'

const querySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD'),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD'),
})

/** Most undated drafts listed beside the calendar, newest first. */
const UNSCHEDULED_LIMIT = 100

const COLUMNS = {
  id: true,
  title: true,
  status: true,
  typeId: true,
  authorId: true,
  sourceItemId: true,
  version: true,
  publishedAt: true,
  scheduledAt: true,
  eventStartAt: true,
  eventEndAt: true,
  eventAllDay: true,
  eventLocation: true,
  eventRecurrence: true,
} as const

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'viewer')

  const db = useDb(event)
  const siteId = requireSiteId(event)
  const { from, to } = parseQuery(event, querySchema)
  const timeZone = (await getSiteInfo(event, siteId))?.timezone || 'UTC'

  // Days are the site's own, and stored dates come in two text forms ("…T09:00:00.000Z" and
  // "… 09:00:00") that don't compare exactly. So this reads a day either side, which covers
  // every time zone and both forms, and the exact day is worked out below.
  const fromTs = floatingDate(addDays(from, -1))
  const toTs = floatingDate(addDays(to, 2))

  // Independent queries — types doesn't filter rows (typeId is just mapped in afterward).
  const [types, rows, undated] = await Promise.all([
    db.query.contentTypes.findMany({
      where: eq(contentTypes.siteId, siteId),
      columns: { id: true, slug: true, name: true },
    }),
    db.query.contentItems.findMany({
      where: and(
        eq(contentItems.siteId, siteId),
        ne(contentItems.status, 'trashed'),
        or(
          and(gte(contentItems.publishedAt, fromTs), lte(contentItems.publishedAt, toTs)),
          and(gte(contentItems.scheduledAt, fromTs), lte(contentItems.scheduledAt, toTs)),
          // Anything overlapping the range, so a long event shows in each month it covers.
          and(lte(contentItems.eventStartAt, toTs), gte(lastEventDate, fromTs)),
          // A repeating event's first date can be long before the range it has dates in.
          and(lte(contentItems.eventStartAt, toTs), isNotNull(contentItems.eventRecurrence)),
        ),
      ),
      columns: COLUMNS,
    }),
    db.query.contentItems.findMany({
      where: and(
        eq(contentItems.siteId, siteId),
        inArray(contentItems.status, ['draft', 'review']),
        isNull(contentItems.publishedAt),
        isNull(contentItems.scheduledAt),
        isNull(contentItems.eventStartAt),
        isNull(contentItems.sourceItemId),
      ),
      orderBy: [desc(contentItems.updatedAt)],
      limit: UNSCHEDULED_LIMIT,
      columns: COLUMNS,
    }),
  ])
  // Just what the page shows and filters by — a busy month is hundreds of entries.
  const typeMap = Object.fromEntries(types.map(t => [t.id, { slug: t.slug, name: t.name }]))

  type Row = (typeof rows)[number]
  const describe = ({ authorId, sourceItemId: _source, eventRecurrence: _rule, typeId, ...row }: Row) => ({
    ...row,
    type: typeMap[typeId] ?? null,
    canEdit: canEditContentItem(role, userId, { authorId, status: row.status }),
  })

  const items = rows.flatMap((row) => {
    // A translation shares its original's date; it would only be the same event twice.
    if (row.eventStartAt && row.sourceItemId) return []
    // Each date of a series is its own entry, and not something to drag: moving one date
    // isn't what dragging would do. The event's editor changes the series.
    if (row.eventRecurrence && row.eventStartAt) {
      const times = { eventStartAt: row.eventStartAt, eventEndAt: row.eventEndAt, eventAllDay: row.eventAllDay }
      return occurrencesBetween(times, row.eventRecurrence, timeZone, from, to).map((date) => {
        const range = eventDayRange({ eventStartAt: date.startAt, eventEndAt: date.endAt, eventAllDay: row.eventAllDay }, timeZone)
        return {
          ...describe(row),
          eventStartAt: date.startAt,
          eventEndAt: date.endAt,
          // A date changed on its own may be somewhere else that day (QA BUG-026).
          ...(date.change?.location !== undefined && { eventLocation: date.change.location }),
          calendarDate: range?.first ?? date.date,
          calendarEndDate: range?.last ?? date.date,
          repeats: true,
        }
      })
    }
    const { first, last } = calendarDays(row, timeZone)
    if (!first || first > to || last < from) return []
    return [{ ...describe(row), calendarDate: first, calendarEndDate: last }]
  })

  // Appointments are people's bookings, so only those who can see Admin → Appointments
  // (editor+) get them (QA BUG-038). Live ones only: confirmed, or waiting for approval.
  const booked = roleAtLeast(role, 'editor')
    ? await db.select({
        id: appointments.id,
        serviceName: appointments.serviceName,
        name: appointments.name,
        startsAt: appointments.startsAt,
        endsAt: appointments.endsAt,
        status: appointments.status,
      })
        .from(appointments)
        .where(and(
          eq(appointments.siteId, siteId),
          inArray(appointments.status, ['confirmed', 'requested']),
          gte(appointments.startsAt, fromTs),
          lte(appointments.startsAt, toTs),
        ))
    : []
  const appointmentItems = booked.flatMap((a) => {
    const day = utcToZoned(a.startsAt, timeZone).slice(0, 10)
    return !day || day < from || day > to ? [] : [appointmentEntry(a, day)]
  })

  return { items: [...items, ...appointmentItems], unscheduled: undated.map(describe), timeZone }
})

/** An appointment shaped like a calendar entry: not draggable, links to Admin → Appointments. */
function appointmentEntry(a: { id: string; serviceName: string; name: string; startsAt: string; endsAt: string; status: string }, day: string) {
  return {
    id: `appointment:${a.id}`,
    title: `${a.serviceName}: ${a.name}`,
    status: a.status,
    type: { slug: 'appointment', name: 'Appointment' },
    version: 0,
    canEdit: false,
    publishedAt: null,
    scheduledAt: null,
    eventStartAt: a.startsAt,
    eventEndAt: a.endsAt,
    eventAllDay: false,
    eventLocation: null,
    calendarDate: day,
    calendarEndDate: day,
    link: '/admin/appointments',
  }
}

// Events anchor to their dates. Published items anchor to when they went out, anything else
// with a publish date (scheduled, or a planned draft) to that date.
function calendarDays(row: Pick<typeof contentItems.$inferSelect, 'status' | 'publishedAt' | 'scheduledAt' | 'eventStartAt' | 'eventEndAt' | 'eventAllDay'>, timeZone: string): { first: string; last: string } {
  if (row.eventStartAt) {
    const range = eventDayRange({ eventStartAt: row.eventStartAt, eventEndAt: row.eventEndAt, eventAllDay: row.eventAllDay }, timeZone)
    if (range) return range
  }
  const anchor = row.status === 'published' || row.status === 'archived'
    ? row.publishedAt ?? row.scheduledAt
    : row.scheduledAt ?? row.publishedAt
  const day = utcToZoned(anchor, timeZone).slice(0, 10)
  return { first: day, last: day }
}
