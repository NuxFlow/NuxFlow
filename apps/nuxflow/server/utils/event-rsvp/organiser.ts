import type { H3Event } from 'h3'
import { and, eq, gt, gte, ne, notInArray, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { contentItems, eventRsvps } from '@nuxflow/db/schema'
import { eventDay, type EventRecurrence } from '@nuxflow/canvas/events'
import { useDb, type Db } from '../db'
import { normalizeEmail } from '../mailing-list'
import { requireSiteId } from '../site-context'
import { resolveStripeProvider } from '../payments/resolve'
import { holdingStillUsable, returnCredits } from '../class-passes'
import { refundPayment } from '../orders'
import { canSendRsvpEmail, notifyTeam, type RefundNote, type RsvpEmail, sendRsvpEmail } from './emails'
import { promoteWaitlist } from './seats'
import { MAX_BOOKINGS_PER_CHANGE, type RsvpRow } from './shared'
import { getRsvpEvent, type RsvpEvent, type RsvpSlot, slotOf } from './slots'
import { announceBooking, FRESH_BOOKING, type RsvpInput } from './visitor'

// ── Giving money and credits back ───────────────────────────────────────────

/**
 * Gives back what a booking paid. Returns how, for the email's wording. Throws when Stripe
 * refuses, before anything changes, so the booking is still there to try again.
 */
async function refundBooking(event: H3Event, row: RsvpRow): Promise<RefundNote> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const now = new Date().toISOString()

  if (row.paymentMethod === 'card' && row.paymentStatus === 'paid' && row.stripePaymentIntentId) {
    try {
      await refundPayment(event, { paymentIntentId: row.stripePaymentIntentId, idempotencyKey: `booking-refund-${row.id}-${row.stripePaymentIntentId}`, reason: 'Booking cancelled' })
    }
    catch (err) {
      console.error('[event-rsvp] Refund failed:', err)
      httpError({ status: 502, message: err instanceof Error ? `Stripe refused the refund: ${err.message}` : 'Stripe refused the refund.' })
    }
    await db.update(eventRsvps).set({ paymentStatus: 'refunded', updatedAt: now })
      .where(and(eq(eventRsvps.id, row.id), eq(eventRsvps.siteId, siteId)))
    return 'card'
  }

  if (row.paymentMethod === 'pass' && row.creditsSpent > 0 && row.passHoldingId) {
    // The update's condition claims them, so two cancels can't give them back twice.
    const [claimed] = await db.update(eventRsvps)
      .set({ creditsSpent: 0, paymentStatus: 'refunded', updatedAt: now })
      .where(and(eq(eventRsvps.id, row.id), eq(eventRsvps.siteId, siteId), gt(eventRsvps.creditsSpent, 0)))
      .returning({ id: eventRsvps.id })
    if (claimed) await returnCredits(db, siteId, row.passHoldingId, row.creditsSpent)
    return await holdingStillUsable(db, siteId, row.passHoldingId) ? 'pass' : 'pass_unusable'
  }
  return null
}

// ── Changes by the organiser (and cancellations) ────────────────────────────

interface StatusChangeOptions {
  /** Whether a cancellation gives back what was paid. */
  refund?: boolean
  /** Whether the place freed goes to the waitlist. Not when the date itself is off. */
  promote?: boolean
}

/** Changes a booking's status, then offers any place it freed to the waitlist. */
export async function setRsvpStatus(event: H3Event, row: RsvpRow, status: 'confirmed' | 'waitlist' | 'cancelled', opts: StatusChangeOptions = {}): Promise<RefundNote> {
  const siteId = requireSiteId(event)
  const now = new Date().toISOString()
  const refund = status === 'cancelled' && (opts.refund ?? true) ? await refundBooking(event, row) : null

  // Someone leaving part-way through paying: don't leave a checkout open that could still
  // take their money after they've given up the place.
  if (status === 'cancelled' && row.status === 'held' && row.stripeSessionId) {
    const stripe = await resolveStripeProvider(event)
    await stripe?.expireCheckoutSession(row.stripeSessionId).catch(() => null)
  }

  await useDb(event).update(eventRsvps)
    .set({
      status,
      updatedAt: now,
      holdExpiresAt: null,
      cancelledAt: status === 'cancelled' ? now : null,
      confirmedAt: row.confirmedAt ?? now,
    })
    .where(and(eq(eventRsvps.id, row.id), eq(eventRsvps.siteId, siteId)))
  const announce = status === 'confirmed' && row.status !== 'confirmed' ? 'booking.created' as const
    : status === 'cancelled' && row.status === 'confirmed' ? 'booking.cancelled' as const
      : null
  if (announce) {
    const series = await getRsvpEvent(useDb(event), siteId, row.contentItemId)
    if (series) announceBooking(event, series, row, announce)
  }
  const hadSeats = row.status === 'confirmed' || row.status === 'held' || row.status === 'offered'
  if (hadSeats && status !== 'confirmed' && opts.promote !== false) await promoteWaitlist(event, row.contentItemId, row.occurrenceDate)
  return refund
}

/** Tells a person the organiser changed their booking. Never fails the change itself. */
export async function emailOrganiserChange(event: H3Event, item: RsvpSlot, row: RsvpRow, status: 'confirmed' | 'waitlist' | 'cancelled', refund: RefundNote = null): Promise<void> {
  const kind: RsvpEmail = status === 'cancelled' ? 'cancelled' : status === 'waitlist' ? 'waitlist' : row.status === 'waitlist' ? 'promoted' : 'confirmed'
  await sendRsvpEmail(event, item, row, kind, refund).catch((err) => {
    console.error('[event-rsvp] Organiser change email failed:', err)
  })
}

/**
 * Adds someone by hand, e.g. a phone booking. May go over capacity. With `sendEmail` they get
 * the usual "you're on the list" email (calendar and cancel links included); a failed send
 * doesn't undo the booking.
 */
export async function addRsvpByOrganiser(event: H3Event, item: RsvpSlot, input: RsvpInput & { sendEmail?: boolean }): Promise<string> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const email = normalizeEmail(input.email)
  const existing = await db.query.eventRsvps.findFirst({
    where: and(eq(eventRsvps.contentItemId, item.id), eq(eventRsvps.occurrenceDate, item.occurrenceDate), eq(eventRsvps.email, email), eq(eventRsvps.siteId, siteId)),
    columns: { id: true, status: true },
  })
  if (existing && existing.status !== 'cancelled') conflict('That address is already on this event\'s list.')

  const now = new Date().toISOString()
  const name = input.name.trim().slice(0, 100)
  const id = existing?.id ?? ulid()
  if (existing) {
    await db.update(eventRsvps)
      .set({ ...FRESH_BOOKING, name, seats: input.seats, status: 'confirmed', paymentMethod: null, startsAt: item.eventStartAt, confirmedAt: now, updatedAt: now })
      .where(and(eq(eventRsvps.id, existing.id), eq(eventRsvps.siteId, siteId)))
  }
  else {
    await db.insert(eventRsvps).values({ id, siteId, contentItemId: item.id, occurrenceDate: item.occurrenceDate, startsAt: item.eventStartAt, email, name, seats: input.seats, status: 'confirmed', confirmedAt: now })
  }
  const added = { id, occurrenceDate: item.occurrenceDate, name, email, seats: input.seats }
  announceBooking(event, item, added, 'booking.created')
  if (input.sendEmail && await canSendRsvpEmail(event)) {
    await sendRsvpEmail(event, item, added, 'confirmed').catch(err => console.error('[event-rsvp] Added-by-organiser email failed:', err))
  }
  return id
}

/**
 * Cancels every booking on one date, with everything given back and everyone told. For a
 * repeating event the date also comes out of the series; a one-off stops taking bookings.
 * A refund Stripe refuses leaves that booking in place and is counted, so running this again
 * only has the remaining ones to do.
 */
export async function cancelEventDate(event: H3Event, series: RsvpEvent, date: string): Promise<{ cancelled: number; failed: number }> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const slot = slotOf(series, date) ?? { ...series, occurrenceDate: date }
  if (series.eventRecurrence) {
    const skip = [...new Set([...(series.eventRecurrence.skip ?? []), date])].sort()
    // The version moves too, so an editor left open is told, rather than its next autosave
    // quietly putting the cancelled date back.
    await db.update(contentItems).set({ eventRecurrence: { ...series.eventRecurrence, skip }, version: sql`${contentItems.version} + 1` })
      .where(and(eq(contentItems.id, series.id), eq(contentItems.siteId, siteId)))
  }
  else {
    // A one-off called off: bookings stop, and the page, listings and Google say it's cancelled.
    await db.update(contentItems).set({ eventRsvpEnabled: false, eventStatus: 'cancelled', version: sql`${contentItems.version} + 1` })
      .where(and(eq(contentItems.id, series.id), eq(contentItems.siteId, siteId)))
  }

  const rows = await db.query.eventRsvps.findMany({
    where: and(eq(eventRsvps.siteId, siteId), eq(eventRsvps.contentItemId, series.id), eq(eventRsvps.occurrenceDate, date), ne(eventRsvps.status, 'cancelled')),
    limit: MAX_BOOKINGS_PER_CHANGE,
  })
  let cancelled = 0
  let failed = 0
  for (const row of rows) {
    try {
      const refund = await setRsvpStatus(event, row, 'cancelled', { refund: true, promote: false })
      cancelled++
      // Someone who never confirmed their address has nothing to be told about.
      if (row.status !== 'pending') {
        await sendRsvpEmail(event, slot, row, 'date_cancelled', refund).catch(err => console.error('[event-rsvp] Cancellation email failed:', err))
      }
    }
    catch (err) {
      failed++
      console.error('[event-rsvp] Cancelling a booking failed:', err)
    }
  }
  return { cancelled, failed }
}

/**
 * After an event's dates or place change: each upcoming booking is moved to its date's new
 * time and told, or, if its date no longer exists, cancelled and given back what it paid.
 */
export async function reconcileBookings(event: H3Event, itemId: string, opts: {
  timesChanged: boolean
  placeChanged: boolean
  /** The series' rule before this save, when it changed: a date whose own place, teacher or room changed tells its people. */
  previousRecurrence?: EventRecurrence | null
}): Promise<void> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const series = await getRsvpEvent(db, siteId, itemId)
  if (!series) return
  const now = new Date().toISOString()
  const rows = await db.query.eventRsvps.findMany({
    where: and(
      eq(eventRsvps.siteId, siteId),
      eq(eventRsvps.contentItemId, itemId),
      notInArray(eventRsvps.status, ['cancelled']),
      gte(eventRsvps.startsAt, now),
    ),
    limit: MAX_BOOKINGS_PER_CHANGE,
  })
  let failed = 0
  for (const row of rows) {
    // A one-off that became a series keeps its bookings on the first date. A series that
    // became a one-off has lost every date but that one.
    const firstDay = eventDay(series.eventStartAt, series.eventAllDay, series.timeZone)
    const date = series.eventRecurrence ? row.occurrenceDate || firstDay : row.occurrenceDate
    const slot = !series.eventRecurrence && row.occurrenceDate && row.occurrenceDate !== firstDay ? null : slotOf(series, date)
    if (slot && slot.occurrenceDate !== row.occurrenceDate) {
      await db.update(eventRsvps).set({ occurrenceDate: slot.occurrenceDate, updatedAt: now })
        .where(and(eq(eventRsvps.id, row.id), eq(eventRsvps.siteId, siteId)))
    }
    if (!slot?.eventStartAt) {
      const past = { ...series, occurrenceDate: row.occurrenceDate, eventStartAt: row.startsAt, eventEndAt: null }
      try {
        const refund = await setRsvpStatus(event, row, 'cancelled', { refund: true, promote: false })
        if (row.status !== 'pending') await sendRsvpEmail(event, past, row, 'date_cancelled', refund)
      }
      catch (err) {
        failed++
        console.error('[event-rsvp] Cancelling a removed date failed:', err)
      }
      continue
    }
    // A rule change can move one date on its own (a changed date's new time).
    const moved = (opts.timesChanged || opts.previousRecurrence !== undefined) && slot.eventStartAt !== row.startsAt
    if (moved) {
      // The reminder goes out again if the new time is further away.
      await db.update(eventRsvps).set({ startsAt: slot.eventStartAt, reminderSentAt: null, secondReminderSentAt: null, updatedAt: now })
        .where(and(eq(eventRsvps.id, row.id), eq(eventRsvps.siteId, siteId)))
    }
    const dateChanged = opts.previousRecurrence !== undefined && dateDetails(opts.previousRecurrence, slot.occurrenceDate) !== dateDetails(series.eventRecurrence, slot.occurrenceDate)
    if ((moved || opts.placeChanged || dateChanged) && (row.status === 'confirmed' || row.status === 'waitlist' || row.status === 'offered')) {
      await sendRsvpEmail(event, slot, row, 'changed').catch(err => console.error('[event-rsvp] Change email failed:', err))
    }
  }
  if (failed) {
    notifyTeam(event, series, `Couldn't refund everyone: ${series.title}`, `${failed} ${failed === 1 ? 'booking' : 'bookings'} on a removed date couldn't be refunded. Open the attendee list to try again.`)
  }
}

/** What one date of a series has of its own besides its times, to tell whether it changed. */
function dateDetails(rule: EventRecurrence | null | undefined, date: string): string {
  const change = date ? rule?.overrides?.[date] : undefined
  return JSON.stringify([change?.location, change?.teacherId, change?.roomId])
}

/** Whether deleting an event would lose track of what people paid for upcoming dates. */
export async function hasPaidUpcomingBookings(db: Db, siteId: string, itemId: string): Promise<boolean> {
  const row = await db.query.eventRsvps.findFirst({
    where: and(
      eq(eventRsvps.siteId, siteId),
      eq(eventRsvps.contentItemId, itemId),
      eq(eventRsvps.status, 'confirmed'),
      eq(eventRsvps.paymentStatus, 'paid'),
      gte(eventRsvps.startsAt, new Date().toISOString()),
    ),
    columns: { id: true },
  })
  return Boolean(row)
}
