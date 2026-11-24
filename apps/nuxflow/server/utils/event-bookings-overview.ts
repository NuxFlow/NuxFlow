import { and, eq, gt, gte, inArray, isNull, notInArray, or, sql } from 'drizzle-orm'
import { contentItems, contentTypes, eventRsvps, sites } from '@nuxflow/db/schema'
import { eventHasEnded, formatEventWhen, upcomingOccurrences } from '@nuxflow/canvas/events'
import type { Db } from './db'
import { IN_LIST_CHUNK } from './db-helpers'
import { chunk } from '../../shared/lib/array'
import type { AdminBookingsOverview } from '../../shared/lib/booking-types'

/** More than any site lists on one screen; the overview is upcoming events only. */
const MAX_EVENTS = 200

/**
 * Admin → Bookings: every event taking bookings that hasn't finished yet, with its next
 * date and how many places are taken across its upcoming dates. Counts only, never
 * attendees (those are on each event's own Attendees page). Translations share their
 * original's list, so only originals are listed.
 */
export async function bookingsOverview(db: Db, siteId: string): Promise<AdminBookingsOverview> {
  const now = new Date()
  const nowIso = now.toISOString()
  const [site, rows] = await Promise.all([
    db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { timezone: true, locale: true } }),
    db.select({
      id: contentItems.id,
      title: contentItems.title,
      status: contentItems.status,
      eventStartAt: contentItems.eventStartAt,
      eventEndAt: contentItems.eventEndAt,
      eventAllDay: contentItems.eventAllDay,
      eventRecurrence: contentItems.eventRecurrence,
      eventRsvpCapacity: contentItems.eventRsvpCapacity,
      eventPrice: contentItems.eventPrice,
    })
      .from(contentItems)
      .where(and(
        eq(contentItems.siteId, siteId),
        eq(contentItems.eventRsvpEnabled, true),
        isNull(contentItems.sourceItemId),
        notInArray(contentItems.status, ['archived']),
        inArray(contentItems.typeId, db.select({ id: contentTypes.id }).from(contentTypes).where(and(eq(contentTypes.siteId, siteId), eq(contentTypes.slug, 'event')))),
      )),
  ])
  const timeZone = site?.timezone || 'UTC'
  const locale = site?.locale || 'en'

  // Each event's next date: a series' next occurrence, a one-off's own (while it's on).
  const upcoming = rows.flatMap((r) => {
    if (!r.eventStartAt) return []
    const times = { eventStartAt: r.eventStartAt, eventEndAt: r.eventEndAt, eventAllDay: r.eventAllDay }
    if (r.eventRecurrence) {
      const next = upcomingOccurrences(times, r.eventRecurrence, timeZone, 1, now)[0]
      if (!next) return []
      return [{ row: r, sortKey: next.startAt, when: formatEventWhen({ eventStartAt: next.startAt, eventEndAt: next.endAt, eventAllDay: r.eventAllDay }, timeZone, locale) }]
    }
    if (eventHasEnded(times, timeZone, now)) return []
    return [{ row: r, sortKey: r.eventStartAt, when: formatEventWhen(times, timeZone, locale) }]
  }).sort((a, b) => a.sortKey.localeCompare(b.sortKey)).slice(0, MAX_EVENTS)

  // Places on the dates still to come (starts_at), without holds that have run out.
  const counts = new Map<string, Record<'confirmed' | 'waitlist' | 'pending', number>>()
  for (const ids of chunk(upcoming.map(u => u.row.id), IN_LIST_CHUNK)) {
    const totals = await db.select({
      itemId: eventRsvps.contentItemId,
      status: eventRsvps.status,
      seats: sql<number>`coalesce(sum(${eventRsvps.seats}), 0)`,
    })
      .from(eventRsvps)
      .where(and(
        eq(eventRsvps.siteId, siteId),
        inArray(eventRsvps.contentItemId, ids),
        or(isNull(eventRsvps.startsAt), gte(eventRsvps.startsAt, nowIso)),
        or(notInArray(eventRsvps.status, ['held', 'offered']), gt(eventRsvps.holdExpiresAt, nowIso)),
      ))
      .groupBy(eventRsvps.contentItemId, eventRsvps.status)
    for (const t of totals) {
      const c = counts.get(t.itemId) ?? { confirmed: 0, waitlist: 0, pending: 0 }
      const n = Number(t.seats)
      if (t.status === 'confirmed' || t.status === 'held' || t.status === 'offered') c.confirmed += n
      else if (t.status === 'waitlist') c.waitlist += n
      else if (t.status === 'pending') c.pending += n
      counts.set(t.itemId, c)
    }
  }

  return {
    events: upcoming.map(({ row, when }) => ({
      id: row.id,
      title: row.title,
      status: row.status,
      nextDate: when,
      repeats: Boolean(row.eventRecurrence),
      capacity: row.eventRsvpCapacity ?? null,
      paid: (row.eventPrice ?? 0) > 0,
      ...(counts.get(row.id) ?? { confirmed: 0, waitlist: 0, pending: 0 }),
    })),
  }
}
