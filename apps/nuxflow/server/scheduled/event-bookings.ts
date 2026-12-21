import { getFallbackEnv } from '../utils/cf-env'
import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, lte, notInArray, or, sql } from 'drizzle-orm'
import { eventRsvps, sites } from '@nuxflow/db/schema'
import { useDb } from '../utils/db'
import { createSystemEvent } from '../utils/system-event'
import { expireHold, sendBookingReminder } from '../utils/event-rsvp/payments'
import type { RsvpRow } from '../utils/event-rsvp/shared'
import { reminderDueSql, reminderWindowEnd, type ReminderKind } from '../utils/booking-reminder-sql'
import { IN_LIST_CHUNK } from '../utils/db-helpers'
import { chunk } from '../../shared/lib/array'
import type { ScheduledCloudflareContext } from './publish-scheduled'

/** Most bookings handled per run. Whatever's left waits for the next hour. */
const BATCH = 75

/**
 * Hourly, across every site: places kept for someone whose time has run out go to the next
 * person (the seats stopped counting the moment the time was up, so this is about telling
 * people and moving the waitlist), and reminders go out, timed per event (its editor's
 * Reminder emails setting).
 */
export async function sweepEventBookings(cloudflare?: ScheduledCloudflareContext) {
  const db = useDb()
  const now = new Date()
  const nowIso = now.toISOString()

  // A suspended site changes nothing, and a site being moved does its work once it arrives.
  const closed = db.select({ id: sites.id }).from(sites).where(or(eq(sites.status, 'suspended'), isNotNull(sites.moveState)))

  const eventHours = (column: string) => sql`(select ci.${sql.raw(column)} from content_items ci where ci.id = ${eventRsvps.contentItemId})`
  const dueReminders = (kind: ReminderKind) => db.query.eventRsvps.findMany({
    where: and(
      eq(eventRsvps.status, 'confirmed'),
      isNull(kind === 'first' ? eventRsvps.reminderSentAt : eventRsvps.secondReminderSentAt),
      gte(eventRsvps.startsAt, nowIso),
      lte(eventRsvps.startsAt, reminderWindowEnd(now)),
      reminderDueSql({
        kind,
        startsAt: eventRsvps.startsAt,
        bookedAt: sql`coalesce(${eventRsvps.confirmedAt}, ${eventRsvps.createdAt})`,
        first: eventHours('event_reminder_hours'),
        second: eventHours('event_second_reminder_hours'),
        now,
      }),
      notInArray(eventRsvps.siteId, closed),
    ),
    orderBy: [asc(eventRsvps.startsAt)],
    limit: BATCH,
  })

  const [lapsed, firstDue, secondDue] = await Promise.all([
    db.query.eventRsvps.findMany({
      where: and(
        inArray(eventRsvps.status, ['held', 'offered']),
        lt(eventRsvps.holdExpiresAt, nowIso),
        notInArray(eventRsvps.siteId, closed),
      ),
      orderBy: [asc(eventRsvps.holdExpiresAt)],
      limit: BATCH,
    }),
    dueReminders('first'),
    dueReminders('second'),
  ])
  const reminders = [...firstDue, ...secondDue]
  if (lapsed.length === 0 && reminders.length === 0) return { expired: 0, reminded: 0 }

  const siteIds = [...new Set([...lapsed, ...reminders].map(r => r.siteId))]
  const domainRows = (await Promise.all(chunk(siteIds, IN_LIST_CHUNK).map(ids =>
    db.query.sites.findMany({
      where: inArray(sites.id, ids),
      columns: { id: true, domain: true },
    }),
  ))).flat()
  const domains = new Map(domainRows.map(s => [s.id, s.domain]))

  const eventFor = (siteId: string) => {
    const domain = domains.get(siteId)
    if (!domain) return null
    const event = createSystemEvent({ env: cloudflare?.env ?? getFallbackEnv(), ctx: cloudflare?.context, siteId, host: domain })
    event.context.publicOrigin = `https://${domain}`
    return event
  }

  const each = async (rows: RsvpRow[], work: (event: NonNullable<ReturnType<typeof eventFor>>, row: RsvpRow) => Promise<void>) => {
    let done = 0
    for (const row of rows) {
      const event = eventFor(row.siteId)
      if (!event) continue
      // One bad address or event must not stop everyone else's.
      await work(event, row).then(() => { done++ }).catch(err => console.error(`[event-bookings] Booking ${row.id} failed:`, err))
    }
    return done
  }

  return {
    expired: await each(lapsed, expireHold),
    reminded: await each(firstDue, (event, row) => sendBookingReminder(event, row, 'first'))
      + await each(secondDue, (event, row) => sendBookingReminder(event, row, 'second')),
  }
}
