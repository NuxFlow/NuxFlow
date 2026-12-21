import type { H3Event } from 'h3'
import { and, asc, eq, gte, lt } from 'drizzle-orm'
import { appointments, eventRsvps } from '@nuxflow/db/schema'
import { addDays, eventDayRange, formatEventWhen, parseStoredDate, todayIn, zonedToUtc } from '@nuxflow/canvas/events'
import { useDb } from './db'
import { requireSiteId } from './site-context'
import { getSiteInfo } from './site-info'
import { getRsvpEvent, slotForRow, type RsvpEvent } from './event-rsvp/slots'
import { placeFor } from './appointments/emails'
import { notFound, validationError } from './response'
import type { Attendance, DayList, DayListEntry } from '../../shared/lib/booking-types'

// Admin → Today's bookings: one day's confirmed event bookings and appointments together, as
// a door list the team can tick people off on. Ticks go in the `attendance` column both tables
// have: 'attended', 'no_show', or null for not marked. The attendee list marks them too.

/** Most bookings of each kind read for one day. */
const DAY_LIMIT = 500
/** A multi-day event's bookings start on its first day: look back this far for them. */
const LOOKBACK_DAYS = 62

export async function listBookingsForDay(event: H3Event, requested?: string): Promise<DayList> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const site = await getSiteInfo(event, siteId)
  const timeZone = site?.timezone || 'UTC'
  const locale = site?.locale || 'en'
  const date = requested ?? todayIn(timeZone)
  const dayStart = zonedToUtc(`${date}T00:00`, timeZone)!
  const dayEnd = zonedToUtc(`${addDays(date, 1)}T00:00`, timeZone)!

  const [rsvps, appts] = await Promise.all([
    // Wide on purpose (all-day dates are stored as UTC midnight, long events started earlier);
    // eventDayRange() below decides what's really on this day.
    db.query.eventRsvps.findMany({
      where: and(
        eq(eventRsvps.siteId, siteId),
        eq(eventRsvps.status, 'confirmed'),
        gte(eventRsvps.startsAt, new Date(Date.parse(dayStart) - LOOKBACK_DAYS * 86_400_000).toISOString()),
        lt(eventRsvps.startsAt, new Date(Date.parse(dayEnd) + 86_400_000).toISOString()),
      ),
      orderBy: [asc(eventRsvps.startsAt), asc(eventRsvps.name)],
      limit: DAY_LIMIT,
    }),
    db.query.appointments.findMany({
      where: and(
        eq(appointments.siteId, siteId),
        eq(appointments.status, 'confirmed'),
        gte(appointments.startsAt, dayStart),
        lt(appointments.startsAt, dayEnd),
      ),
      orderBy: [asc(appointments.startsAt)],
      limit: DAY_LIMIT,
    }),
  ])

  const events = new Map<string, RsvpEvent | null>()
  for (const id of new Set(rsvps.map(r => r.contentItemId))) events.set(id, await getRsvpEvent(db, siteId, id))

  const groups = new Map<string, DayListEntry>()
  for (const row of rsvps) {
    const item = events.get(row.contentItemId)
    if (!item) continue
    const slot = slotForRow(item, row)
    const times = { eventStartAt: slot.eventStartAt ?? row.startsAt ?? '', eventEndAt: slot.eventEndAt, eventAllDay: slot.eventAllDay }
    const range = eventDayRange(times, timeZone)
    if (!range || range.first > date || range.last < date) continue
    const key = `${row.contentItemId}:${row.occurrenceDate}`
    let entry = groups.get(key)
    if (!entry) {
      entry = {
        kind: 'event',
        key,
        title: item.title,
        when: formatEventWhen(times, timeZone, locale),
        startsAt: times.eventStartAt,
        // The date's own place when it was changed on its own (QA BUG-026).
        location: slot.eventLocation ?? '',
        adminUrl: `/admin/events/${item.id}`,
        status: item.eventStatus === 'postponed' || item.eventStatus === 'cancelled' ? item.eventStatus : null,
        people: [],
      }
      groups.set(key, entry)
    }
    const price = item.eventPrice ?? 0
    entry.people.push({
      id: row.id,
      name: row.name,
      email: row.email,
      phone: '',
      seats: row.seats,
      paymentMethod: row.paymentMethod,
      paymentStatus: row.paymentStatus,
      dueAtDoor: price > 0 && row.paymentStatus !== 'paid' ? price * row.seats : null,
      currency: item.eventCurrency,
      note: '',
      attended: row.attendance === 'attended',
      attendance: row.attendance ?? null,
    })
  }

  const entries: DayListEntry[] = [...groups.values()]
  for (const row of appts) {
    const place = await placeFor(event, row)
    entries.push({
      kind: 'appointment',
      key: row.id,
      title: row.serviceName,
      when: formatEventWhen({ eventStartAt: row.startsAt, eventEndAt: row.endsAt }, timeZone, locale),
      startsAt: row.startsAt,
      location: place.location,
      adminUrl: '/admin/appointments',
      status: null,
      people: [{
        id: row.id,
        name: row.name,
        email: row.email,
        phone: row.phone,
        seats: 1,
        paymentMethod: row.paymentStatus ? 'card' : null,
        paymentStatus: row.paymentStatus,
        dueAtDoor: row.price && row.paymentStatus !== 'paid' ? row.price : null,
        currency: row.currency,
        note: row.note,
        attended: row.attendance === 'attended',
        attendance: row.attendance ?? null,
      }],
    })
  }
  entries.sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.title.localeCompare(b.title))
  return { date, timeZone, entries, truncated: rsvps.length >= DAY_LIMIT || appts.length >= DAY_LIMIT }
}

/**
 * Marks whether someone came: 'attended', 'no_show', or null to clear it. Only a confirmed
 * booking can be marked, since nobody else was expected.
 */
export async function setAttendance(event: H3Event, kind: 'event' | 'appointment', id: string, attendance: Attendance): Promise<{ attended: boolean; attendance: Attendance }> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  // Who came can only be said once the day has come (QA GAP-018: future bookings could be
  // marked). Clearing a mark is always allowed. A booking with no time (an old RSVP to an
  // undated event) is let through.
  if (attendance) {
    const row = kind === 'event'
      ? await db.query.eventRsvps.findFirst({ where: and(eq(eventRsvps.id, id), eq(eventRsvps.siteId, siteId), eq(eventRsvps.status, 'confirmed')), columns: { startsAt: true } })
      : await db.query.appointments.findFirst({ where: and(eq(appointments.id, id), eq(appointments.siteId, siteId), eq(appointments.status, 'confirmed')), columns: { startsAt: true } })
    if (row?.startsAt) {
      const site = await getSiteInfo(event, siteId)
      if (!attendanceDayHasCome(row.startsAt, site?.timezone || 'UTC')) {
        throw validationError('You can mark who came from the day of the booking onwards.')
      }
    }
  }
  const values = { attendance, attendanceAt: attendance ? new Date().toISOString() : null }
  const done = kind === 'event'
    ? await db.update(eventRsvps).set(values)
        .where(and(eq(eventRsvps.id, id), eq(eventRsvps.siteId, siteId), eq(eventRsvps.status, 'confirmed')))
        .returning({ id: eventRsvps.id })
    : await db.update(appointments).set(values)
        .where(and(eq(appointments.id, id), eq(appointments.siteId, siteId), eq(appointments.status, 'confirmed')))
        .returning({ id: appointments.id })
  if (!done.length) notFound('That booking was not found, or isn\'t confirmed.')
  return { attended: attendance === 'attended', attendance }
}

/** True once the booking's day (in the site's time zone) is today or past. */
export function attendanceDayHasCome(startsAt: string, timeZone: string, now: Date = new Date()): boolean {
  const tomorrow = zonedToUtc(`${addDays(todayIn(timeZone, now), 1)}T00:00`, timeZone)
  const start = parseStoredDate(startsAt)
  return !tomorrow || !start || start.getTime() < Date.parse(tomorrow)
}
