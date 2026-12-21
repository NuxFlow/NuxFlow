import type { H3Event } from 'h3'
import { and, asc, eq, sql } from 'drizzle-orm'
import { eventRsvps } from '@nuxflow/db/schema'
import { eventHasStarted, parseStoredDate } from '@nuxflow/canvas/events'
import { useDb, type Db } from '../db'
import { requireSiteId } from '../site-context'
import { sendRsvpEmail } from './emails'
import { HOLD_MS, MAX_PROMOTIONS, OFFER_MS } from './shared'
import { eventTimes, getRsvpEvent, isPaidEvent, type RsvpSlot, slotOf } from './slots'
import { announceBooking } from './visitor'

// ── Taking seats ────────────────────────────────────────────────────────────

// Seats go in one statement, so two people confirming at once can't both take the last
// place: SQLite runs the sum and the update as a single step. Holds and offers count until
// their time is up, so someone at Stripe keeps their place. A row asking for seats is
// `pending` or `waitlist`, so it's never counted in its own sum.
function seatsFit(item: RsvpSlot, now: string) {
  const capacity = item.eventRsvpCapacity
  return sql`(
    select coalesce(sum(taken.seats), 0) from event_rsvps taken
    where taken.content_item_id = ${item.id}
      and taken.occurrence_date = ${item.occurrenceDate}
      and (taken.status = 'confirmed' or (taken.status in ('held', 'offered') and taken.hold_expires_at > ${now}))
  ) + ${eventRsvps.seats} <= ${capacity}`
}

// Someone already waiting keeps their place ahead of a newcomer, even a smaller party.
export function hasRoom(item: RsvpSlot, now: string) {
  if (item.eventRsvpCapacity == null) return sql`1`
  return sql`(${seatsFit(item, now)} and not exists (
    select 1 from event_rsvps waiting
    where waiting.content_item_id = ${item.id}
      and waiting.occurrence_date = ${item.occurrenceDate}
      and waiting.status = 'waitlist'
  ))`
}

function offerExpiry(slot: RsvpSlot, now: Date): string {
  const start = parseStoredDate(slot.eventStartAt)?.getTime() ?? Number.POSITIVE_INFINITY
  return new Date(Math.min(now.getTime() + OFFER_MS, start)).toISOString()
}

/**
 * A confirmed address gets its seats, or joins the waitlist. On a paid event, seats are only
 * kept for them until they pay (`offered`). Null if it wasn't pending.
 */
export async function placeRsvp(db: Db, siteId: string, item: RsvpSlot, id: string, onRoom: 'confirmed' | 'offered'): Promise<'confirmed' | 'offered' | 'waitlist' | null> {
  const nowDate = new Date()
  const now = nowDate.toISOString()
  const room = hasRoom(item, now)
  const [row] = await db.update(eventRsvps)
    .set({
      status: sql`case when ${room} then ${onRoom} else 'waitlist' end` as never,
      holdExpiresAt: onRoom === 'offered' ? sql`case when ${room} then ${offerExpiry(item, nowDate)} else null end` as never : null,
      confirmedAt: now,
      updatedAt: now,
    })
    .where(and(eq(eventRsvps.id, id), eq(eventRsvps.siteId, siteId), eq(eventRsvps.status, 'pending')))
    .returning({ status: eventRsvps.status })
  return (row?.status as 'confirmed' | 'offered' | 'waitlist' | undefined) ?? null
}

/** Moves a pending request to `held`, if there's room. False when there isn't. */
export async function holdSeats(db: Db, siteId: string, item: RsvpSlot, id: string): Promise<boolean> {
  const nowDate = new Date()
  const now = nowDate.toISOString()
  const [row] = await db.update(eventRsvps)
    .set({ status: 'held', holdExpiresAt: new Date(nowDate.getTime() + HOLD_MS).toISOString(), updatedAt: now })
    .where(and(eq(eventRsvps.id, id), eq(eventRsvps.siteId, siteId), eq(eventRsvps.status, 'pending'), hasRoom(item, now)))
    .returning({ id: eventRsvps.id })
  return Boolean(row)
}

/**
 * Gives freed places to one date's waitlist, longest wait first. Stops at the first party
 * that doesn't fit rather than skipping ahead to a smaller one. On a free event they simply
 * get the place. On a paid one it's kept for them to pay for. Does nothing once it has started.
 */
export async function promoteWaitlist(event: H3Event, itemId: string, date = ''): Promise<number> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const series = await getRsvpEvent(db, siteId, itemId)
  const item = series ? slotOf(series, date) : null
  if (!item?.eventStartAt || eventHasStarted(eventTimes(item), item.timeZone)) return 0
  const paid = isPaidEvent(item)

  let promoted = 0
  while (promoted < MAX_PROMOTIONS) {
    const next = await db.query.eventRsvps.findFirst({
      where: and(eq(eventRsvps.siteId, siteId), eq(eventRsvps.contentItemId, itemId), eq(eventRsvps.occurrenceDate, date), eq(eventRsvps.status, 'waitlist')),
      orderBy: [asc(eventRsvps.confirmedAt), asc(eventRsvps.id)],
    })
    if (!next) break
    const nowDate = new Date()
    const now = nowDate.toISOString()
    const [moved] = await db.update(eventRsvps)
      .set(paid
        ? { status: 'offered', holdExpiresAt: offerExpiry(item, nowDate), updatedAt: now }
        : { status: 'confirmed', updatedAt: now })
      .where(and(
        eq(eventRsvps.id, next.id),
        eq(eventRsvps.siteId, siteId),
        eq(eventRsvps.status, 'waitlist'),
        item.eventRsvpCapacity == null ? undefined : seatsFit(item, now),
      ))
      .returning({ id: eventRsvps.id })
    if (!moved) break
    promoted++
    if (!paid) announceBooking(event, item, next, 'booking.created')
    await sendRsvpEmail(event, item, next, paid ? 'offer' : 'promoted').catch((err) => {
      console.error('[event-rsvp] Waitlist email failed:', err)
    })
  }
  return promoted
}

/** Every date of an event that has people waiting, after a change that could free places. */
export async function promoteAllWaitlists(event: H3Event, itemId: string): Promise<void> {
  const db = useDb(event)
  const rows = await db.selectDistinct({ date: eventRsvps.occurrenceDate }).from(eventRsvps)
    .where(and(eq(eventRsvps.siteId, requireSiteId(event)), eq(eventRsvps.contentItemId, itemId), eq(eventRsvps.status, 'waitlist')))
  for (const { date } of rows) await promoteWaitlist(event, itemId, date)
}
