import type { H3Event } from 'h3'
import { and, eq, gt, inArray, notInArray, or, sql } from 'drizzle-orm'
import { contentItems, contentTypes, eventRsvps, sites } from '@nuxflow/db/schema'
import { eventHasStarted, formatEventWhen, occurrenceOn, parseStoredDate, upcomingOccurrences, type EventRecurrence } from '@nuxflow/canvas/events'
import { checkContentAccess } from '../content-access'
import { useDb, type Db } from '../db'
import { requireSiteId } from '../site-context'
import { bookingPaymentsReady, classPassTermIds, passCreditsPerPlace, passOnSaleFor } from '../class-passes'
import { eventPlace, eventResourcesById, eventTeacherLine } from '../event-resources'
import type { RsvpPublicState, RsvpState } from '../../../shared/lib/booking-types'
import { canSendRsvpEmail } from './emails'
import { BOOKABLE_DATES, RSVP_MAX_SEATS, type RsvpRow, type RsvpStatus } from './shared'

// ── The event, and one date of it ───────────────────────────────────────────

const EVENT_COLUMNS = {
  id: true,
  slug: true,
  title: true,
  eventStartAt: true,
  eventEndAt: true,
  eventAllDay: true,
  eventLocation: true,
  eventRsvpEnabled: true,
  eventRsvpCapacity: true,
  eventTeacherId: true,
  eventRoomId: true,
  eventRsvpClosesAt: true,
  eventRsvpCloseHours: true,
  eventStatus: true,
  eventRecurrence: true,
  eventPrice: true,
  eventCurrency: true,
  eventCancelHours: true,
  eventPassesAllowed: true,
  eventPassCredits: true,
} as const

export interface RsvpEvent {
  id: string
  slug: string
  title: string
  eventStartAt: string | null
  eventEndAt: string | null
  eventAllDay: boolean | null
  eventLocation: string | null
  eventRsvpEnabled: boolean | null
  eventRsvpCapacity: number | null
  eventRsvpClosesAt: string | null
  eventRecurrence: EventRecurrence | null
  eventPrice: number | null
  eventCurrency: string | null
  eventCancelHours: number | null
  eventPassesAllowed: boolean | null
  /** Sessions a class pass pays per place. Null counts as 1. */
  eventPassCredits: number | null
  eventRsvpCloseHours: number | null
  eventStatus: 'scheduled' | 'postponed' | 'cancelled' | null
  eventTeacherId: string | null
  eventRoomId: string | null
  /** Names from Admin → Teachers and rooms, for emails and calendar files. */
  teacherName: string | null
  roomName: string | null
  /** The event's own place limit, before any room's caps it. */
  ownCapacity: number | null
  /** Every teacher and room the event or one of its changed dates names. */
  resourceInfo: Record<string, { name: string; capacity: number | null }>
  timeZone: string
  locale: string
}

/**
 * The event as one bookable date. Its start and end are that date's, so everything that
 * only asks "when is it" works the same for a one-off and for a date of a series.
 */
export interface RsvpSlot extends RsvpEvent {
  /** Empty for a one-off event. */
  occurrenceDate: string
}

/** An event by id, for any status — the admin screens and the links in emails. */
export async function getRsvpEvent(db: Db, siteId: string, id: string): Promise<RsvpEvent | null> {
  const [item, site] = await Promise.all([
    db.query.contentItems.findFirst({
      where: and(
        eq(contentItems.id, id),
        eq(contentItems.siteId, siteId),
        // Only the site's Events type takes bookings, whatever event columns another item has.
        inArray(contentItems.typeId, db.select({ id: contentTypes.id }).from(contentTypes).where(and(eq(contentTypes.siteId, siteId), eq(contentTypes.slug, 'event')))),
      ),
      columns: EVENT_COLUMNS,
    }),
    db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { timezone: true, locale: true } }),
  ])
  if (!item) return null
  const changes = Object.values(item.eventRecurrence?.overrides ?? {})
  const resources = await eventResourcesById(db, siteId, [item.eventTeacherId, item.eventRoomId, ...changes.flatMap(c => [c.teacherId, c.roomId])])
  const resourceInfo = Object.fromEntries([...resources].map(([id, r]) => [id, { name: r.name, capacity: r.capacity }]))
  return withResources({
    ...item,
    ownCapacity: item.eventRsvpCapacity,
    resourceInfo,
    teacherName: null,
    roomName: null,
    timeZone: site?.timezone || 'UTC',
    locale: site?.locale || 'en',
  }, item.eventTeacherId, item.eventRoomId)
}

/** The event with this teacher and room: their names, and a room's places capping the event's. */
function withResources<T extends RsvpEvent>(item: T, teacherId: string | null, roomId: string | null): T {
  const room = roomId ? item.resourceInfo[roomId] : undefined
  // A room's places cap the event's, so every seat count follows the smaller.
  const roomCap = room?.capacity ?? null
  const own = item.ownCapacity
  return {
    ...item,
    eventTeacherId: teacherId,
    eventRoomId: roomId,
    eventRsvpCapacity: roomCap != null && (own == null || roomCap < own) ? roomCap : own,
    teacherName: teacherId ? item.resourceInfo[teacherId]?.name ?? null : null,
    roomName: room?.name ?? null,
  }
}

/**
 * The event a visitor is responding to. A translated page uses its original's list, and
 * the gate is the requested page's own, so a members-only event is RSVP-able only by
 * those who can open it.
 */
export async function getPublicRsvpEvent(event: H3Event, id: string): Promise<RsvpEvent> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const page = await db.query.contentItems.findFirst({
    where: and(eq(contentItems.id, id), eq(contentItems.siteId, siteId), eq(contentItems.status, 'published')),
    columns: { id: true, sourceItemId: true, typeId: true, visibility: true, settings: true },
  })
  if (!page) notFound('This event was not found.')
  const type = await db.query.contentTypes.findFirst({
    where: and(eq(contentTypes.id, page.typeId), eq(contentTypes.siteId, siteId)),
    columns: { slug: true },
  })
  if (type?.slug !== 'event') notFound('This event was not found.')

  const gate = await checkContentAccess(event, { id: page.id, sourceItemId: page.sourceItemId, visibility: page.visibility, settings: page.settings as Record<string, unknown> | null }, siteId)
  if (gate) forbidden('You don\'t have access to this event.')

  const found = await getRsvpEvent(db, siteId, page.sourceItemId ?? page.id)
  if (!found?.eventStartAt) notFound('This event was not found.')
  return found
}

export function eventTimes(item: Pick<RsvpEvent, 'eventStartAt' | 'eventEndAt' | 'eventAllDay'>) {
  return { eventStartAt: item.eventStartAt ?? '', eventEndAt: item.eventEndAt, eventAllDay: item.eventAllDay }
}

/** One bookable date of an event, or null when a repeating event has no such date. */
export function slotOf(item: RsvpEvent, date: string | null | undefined): RsvpSlot | null {
  if (!item.eventRecurrence) return { ...item, occurrenceDate: '' }
  if (!date) return null
  const occurrence = occurrenceOn(eventTimes(item), item.eventRecurrence, date, item.timeZone)
  if (!occurrence) return null
  const slot: RsvpSlot = { ...item, occurrenceDate: date, eventStartAt: occurrence.startAt, eventEndAt: occurrence.endAt }
  // One date changed on its own: its place, teacher or room (and so its places).
  const change = occurrence.change
  if (!change) return slot
  if (change.location !== undefined) slot.eventLocation = change.location
  if (change.teacherId === undefined && change.roomId === undefined) return slot
  return withResources(slot, change.teacherId !== undefined ? change.teacherId : item.eventTeacherId, change.roomId !== undefined ? change.roomId : item.eventRoomId)
}

/** The date a booking is for. A date since taken out of the series keeps what it had. */
export function slotForRow(item: RsvpEvent, row: Pick<RsvpRow, 'occurrenceDate' | 'startsAt'>): RsvpSlot {
  return slotOf(item, row.occurrenceDate)
    ?? { ...item, occurrenceDate: row.occurrenceDate, eventStartAt: row.startsAt ?? item.eventStartAt, eventEndAt: null }
}

export function isPaidEvent(item: Pick<RsvpEvent, 'eventPrice'>): boolean {
  return (item.eventPrice ?? 0) > 0
}

/** Seats per status. Holds and offers whose time is up no longer count as anything. */
async function seatTotals(db: Db, siteId: string, itemId: string, now: string) {
  return db
    .select({
      date: eventRsvps.occurrenceDate,
      status: eventRsvps.status,
      seats: sql<number>`coalesce(sum(${eventRsvps.seats}), 0)`,
    })
    .from(eventRsvps)
    .where(and(
      eq(eventRsvps.siteId, siteId),
      eq(eventRsvps.contentItemId, itemId),
      or(notInArray(eventRsvps.status, ['held', 'offered']), gt(eventRsvps.holdExpiresAt, now)),
    ))
    .groupBy(eventRsvps.occurrenceDate, eventRsvps.status)
}

const noCounts = (): Record<RsvpStatus, number> => ({ pending: 0, held: 0, offered: 0, confirmed: 0, waitlist: 0, cancelled: 0 })

/** Sum of the seats per status, for one date of an event, or all of them with no date. */
export async function rsvpCounts(db: Db, siteId: string, itemId: string, date?: string): Promise<Record<RsvpStatus, number>> {
  const counts = noCounts()
  for (const row of await seatTotals(db, siteId, itemId, new Date().toISOString())) {
    if (date === undefined || row.date === date) counts[row.status] += Number(row.seats)
  }
  return counts
}

export function rsvpIsClosed(item: RsvpSlot, now: Date = new Date()): boolean {
  if (!item.eventRsvpEnabled || !item.eventStartAt) return true
  // Postponed or cancelled: nothing new until the organiser says it's going ahead.
  if (item.eventStatus === 'postponed' || item.eventStatus === 'cancelled') return true
  // A closing date only makes sense for one date; each date of a series closes as it starts.
  const closesAt = item.eventRecurrence ? null : parseStoredDate(item.eventRsvpClosesAt)
  if (closesAt && closesAt.getTime() <= now.getTime()) return true
  // "Closes N hours before": each date of a series by its own start (the slot's).
  const start = item.eventRsvpCloseHours ? parseStoredDate(item.eventStartAt) : null
  if (start && start.getTime() - item.eventRsvpCloseHours! * 3_600_000 <= now.getTime()) return true
  return eventHasStarted(eventTimes(item), item.timeZone, now)
}

function slotState(slot: RsvpSlot, counts: Record<RsvpStatus, number>, now: Date) {
  const closed = rsvpIsClosed(slot, now)
  const taken = counts.confirmed + counts.held + counts.offered
  const spotsLeft = !closed && slot.eventRsvpCapacity != null ? Math.max(0, slot.eventRsvpCapacity - taken) : null
  const state: RsvpState = closed ? 'closed' : spotsLeft === 0 || counts.waitlist > 0 ? 'waitlist' : 'open'
  return { state, spotsLeft, maxSeats: Math.min(RSVP_MAX_SEATS, slot.eventRsvpCapacity ?? RSVP_MAX_SEATS) }
}

/** What the event page shows: no personal data, just whether places are left, and how to pay. */
export async function publicRsvpState(event: H3Event, item: RsvpEvent): Promise<RsvpPublicState> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const now = new Date()
  const paid = isPaidEvent(item)

  const totals = await seatTotals(db, siteId, item.id, now.toISOString())
  const countsFor = (date: string) => {
    const counts = noCounts()
    for (const row of totals) if (row.date === date) counts[row.status] += Number(row.seats)
    return counts
  }

  const canPayByCard = paid && await bookingPaymentsReady(event)
  // Spending credits needs an emailed link, and there's no point offering it with no pass
  // on sale that this class can be booked with.
  const canUsePass = paid && item.eventPassesAllowed !== false && await canSendRsvpEmail(event)
    && await passOnSaleFor(db, siteId, await classPassTermIds(db, siteId, item.id))

  const base = {
    enabled: Boolean(item.eventRsvpEnabled),
    price: paid ? item.eventPrice : null,
    currency: paid ? item.eventCurrency || 'USD' : null,
    canPayByCard,
    canUsePass,
    passCredits: canUsePass ? passCreditsPerPlace(item) : null,
    cancelHours: item.eventCancelHours,
  }

  if (!item.eventRecurrence) {
    const slot = slotOf(item, '')!
    const { state, spotsLeft, maxSeats } = slotState(slot, countsFor(''), now)
    // Paid, with no way of paying set up: better closed than a form that fails at the end.
    return { ...base, state: paid && !canPayByCard && !canUsePass ? 'closed' as const : state, spotsLeft, maxSeats, dates: null }
  }

  const dates = upcomingOccurrences(eventTimes(item), item.eventRecurrence, item.timeZone, BOOKABLE_DATES, now).flatMap((occurrence) => {
    const slot = slotOf(item, occurrence.date)
    if (!slot || rsvpIsClosed(slot, now)) return []
    const time = formatEventWhen(eventTimes(slot), item.timeZone, item.locale)
    // A date held somewhere else, or with someone else, says so in the picker.
    const moved = slot.eventLocation !== item.eventLocation || slot.eventRoomId !== item.eventRoomId
    const differs = [moved ? eventPlace(slot.eventLocation, slot.roomName) : null, slot.eventTeacherId !== item.eventTeacherId ? eventTeacherLine(slot.teacherName) : null].filter(Boolean)
    const when = differs.length ? `${time} · ${differs.join(' · ')}` : time
    return [{ date: occurrence.date, when, ...slotState(slot, countsFor(occurrence.date), now) }]
  })
  const bookable = dates.length > 0 && (!paid || canPayByCard || canUsePass)
  return {
    ...base,
    state: bookable ? 'open' as const : 'closed' as const,
    spotsLeft: null,
    maxSeats: Math.min(RSVP_MAX_SEATS, item.eventRsvpCapacity ?? RSVP_MAX_SEATS),
    dates: bookable ? dates : [],
  }
}
