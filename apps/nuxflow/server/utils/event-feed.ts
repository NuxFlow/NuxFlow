import { eventDay, floatingDate, occurrencesBetween, type EventDateChange, type EventRecurrence, type IcsEvent } from '@nuxflow/canvas/events'
import { and, eq, gte, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import { contentItems } from '@nuxflow/db/schema'
import { eventPlace, eventTeacherLine } from './event-resources'

/** Where a single event's calendar file is served (routes/_nuxflow/event-ics/[id].ts). */
export function eventIcsPath(id: string): string {
  return `/_nuxflow/event-ics/${id}`
}

/** The last moment an event covers, as stored: its end, or its start when it has none. */
export const lastEventDate = sql`coalesce(${contentItems.eventEndAt}, ${contentItems.eventStartAt})`

/**
 * Events still on, or over, at `now`. A multi-day event stays upcoming until its end has
 * passed. An all-day event's dates are midnight UTC, so it's compared with today's date in
 * the site's time zone and stays up through its last day.
 */
export function eventTimeframe(which: 'upcoming' | 'past', now: Date, timeZone: string): SQL {
  const nowIso = now.toISOString()
  const today = floatingDate(eventDay(nowIso, false, timeZone))
  const notAllDay = or(isNull(contentItems.eventAllDay), eq(contentItems.eventAllDay, false))
  const compare = which === 'upcoming' ? gte : lt
  return or(
    and(eq(contentItems.eventAllDay, true), compare(lastEventDate, today)),
    and(notAllDay, compare(lastEventDate, nowIso)),
  )!
}

/** What a calendar file needs from a row, with the link pointing at the event's own page. */
export function toIcsEvent(
  row: { id: string; title: string; excerpt: string | null; eventStartAt: string | null; eventEndAt: string | null; eventAllDay: boolean | null; eventLocation: string | null; eventUrl: string | null; updatedAt: string | null; eventStatus?: string | null },
  pageUrl: string,
  /** Names from Admin → Teachers and rooms. */
  resources: { teacherName?: string | null; roomName?: string | null } = {},
): IcsEvent {
  const teacher = eventTeacherLine(resources.teacherName)
  return {
    id: row.id,
    title: row.title,
    excerpt: teacher ? [teacher, row.excerpt].filter(Boolean).join('. ') : row.excerpt,
    eventStartAt: row.eventStartAt ?? '',
    eventEndAt: row.eventEndAt,
    eventAllDay: row.eventAllDay,
    eventLocation: eventPlace(row.eventLocation, resources.roomName),
    url: pageUrl || row.eventUrl,
    updatedAt: row.updatedAt,
    // Postponed: the date is no longer firm. Calendar apps show a cancelled one struck through.
    status: row.eventStatus === 'cancelled' ? 'CANCELLED' : row.eventStatus === 'postponed' ? 'TENTATIVE' : null,
  }
}

/**
 * A repeating event's dates between two days, each as a copy of the row with that date's
 * times. Calendar files list every date as its own entry rather than a repeat rule: a rule
 * in UTC would drift by an hour at each clock change, and a subscribed feed rolls forward
 * by itself anyway.
 */
export function expandSeries<T extends { id: string; eventStartAt: string | null; eventEndAt: string | null; eventAllDay: boolean | null; eventRecurrence: EventRecurrence | null }>(
  row: T,
  timeZone: string,
  from: string,
  to: string,
  max?: number,
): Array<T & { eventStartAt: string; date: string }> {
  if (!row.eventRecurrence || !row.eventStartAt) return []
  const times = { eventStartAt: row.eventStartAt, eventEndAt: row.eventEndAt, eventAllDay: row.eventAllDay }
  return occurrencesBetween(times, row.eventRecurrence, timeZone, from, to, max)
    .map(o => ({ ...row, eventStartAt: o.startAt, eventEndAt: o.endAt, date: o.date, ...dateChangeFields(row, o.change) }))
}

/** A changed date's own place, teacher and room, for the fields the row has. */
function dateChangeFields(row: object, change: EventDateChange | undefined): Record<string, string | null> {
  if (!change) return {}
  const out: Record<string, string | null> = {}
  if (change.location !== undefined && 'eventLocation' in row) out.eventLocation = change.location
  if (change.teacherId !== undefined && 'eventTeacherId' in row) out.eventTeacherId = change.teacherId
  if (change.roomId !== undefined && 'eventRoomId' in row) out.eventRoomId = change.roomId
  return out
}
