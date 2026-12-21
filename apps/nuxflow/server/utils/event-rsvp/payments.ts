import type { H3Event } from 'h3'
import { and, eq, inArray, lt, sql } from 'drizzle-orm'
import { eventRsvps } from '@nuxflow/db/schema'
import type { ReminderKind } from '../booking-reminder-sql'
import { useDb } from '../db'
import { requireSiteId } from '../site-context'
import { refundPayment } from '../orders'
import type { PaymentExtras } from '../../../shared/lib/booking-types'
import { notifyTeam, sendRsvpEmail } from './emails'
import { setRsvpStatus } from './organiser'
import { hasRoom, promoteWaitlist } from './seats'
import type { RsvpRow } from './shared'
import { getRsvpEvent, slotForRow } from './slots'
import { announceBooking } from './visitor'

// ── After Stripe ────────────────────────────────────────────────────────────

/** The payment for a held booking arrived. Safe to run twice for the same payment. */
export async function settleBookingPayment(event: H3Event, payment: { rsvpId: string; sessionId: string; paymentIntentId: string | null; amount: number; currency: string; extras?: PaymentExtras }): Promise<void> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const now = new Date().toISOString()
  const paidFields = {
    status: 'confirmed',
    paymentMethod: 'card',
    paymentStatus: 'paid',
    amountPaid: payment.amount,
    currency: payment.currency.toUpperCase(),
    stripePaymentIntentId: payment.paymentIntentId,
    amountDiscount: payment.extras?.amountDiscount ?? null,
    discountCode: payment.extras?.discountCode ?? null,
    amountTax: payment.extras?.amountTax ?? null,
    holdExpiresAt: null,
    updatedAt: now,
  } as const
  const [settled] = await db.update(eventRsvps)
    .set({ ...paidFields, confirmedAt: now })
    .where(and(
      eq(eventRsvps.id, payment.rsvpId),
      eq(eventRsvps.siteId, siteId),
      eq(eventRsvps.status, 'held'),
      eq(eventRsvps.stripeSessionId, payment.sessionId),
    ))
    .returning()

  const row = settled ?? await db.query.eventRsvps.findFirst({
    where: and(eq(eventRsvps.id, payment.rsvpId), eq(eventRsvps.siteId, siteId)),
  })
  const series = row ? await getRsvpEvent(db, siteId, row.contentItemId) : null
  const slot = row && series ? slotForRow(series, row) : null

  if (settled && slot) {
    await sendRsvpEmail(event, slot, settled, 'paid').catch(err => console.error('[event-rsvp] Booked email failed:', err))
    notifyTeam(event, slot, `New booking: ${slot.title}`, `${settled.name} (${settled.seats}) has paid.`)
    announceBooking(event, slot, settled, 'booking.created')
    return
  }
  // A redelivery of a payment already taken.
  if (row?.paymentStatus === 'paid' && row.stripePaymentIntentId === payment.paymentIntentId) return

  // Paid, but the hold had lapsed. If this is still their latest attempt and the seats are
  // free, they get the place. Otherwise they get their money straight back.
  if (row && slot && row.stripeSessionId === payment.sessionId && row.status === 'cancelled') {
    const [regained] = await db.update(eventRsvps)
      .set({ ...paidFields, confirmedAt: now, cancelledAt: null })
      .where(and(eq(eventRsvps.id, row.id), eq(eventRsvps.siteId, siteId), eq(eventRsvps.status, 'cancelled'), hasRoom(slot, now)))
      .returning()
    if (regained) {
      await sendRsvpEmail(event, slot, regained, 'paid').catch(err => console.error('[event-rsvp] Booked email failed:', err))
      announceBooking(event, slot, regained, 'booking.created')
      return
    }
  }
  if (payment.paymentIntentId) {
    await refundPayment(event, { paymentIntentId: payment.paymentIntentId, idempotencyKey: `booking-refund-${payment.rsvpId}-${payment.paymentIntentId}`, reason: 'Paid after the place had gone' })
  }
  if (row && slot) {
    await sendRsvpEmail(event, slot, row, 'no_place_refunded').catch(err => console.error('[event-rsvp] Refund email failed:', err))
    notifyTeam(event, slot, `Payment refunded: ${slot.title}`, `${row.name} paid after their place had gone, so they were refunded.`)
  }
}

/** A checkout closed unpaid. Only the attempt it belongs to loses its hold. */
export async function releaseExpiredCheckout(event: H3Event, rsvpId: string, sessionId: string): Promise<void> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const now = new Date().toISOString()
  const [released] = await db.update(eventRsvps)
    .set({ status: 'cancelled', cancelledAt: now, holdExpiresAt: null, updatedAt: now })
    .where(and(eq(eventRsvps.id, rsvpId), eq(eventRsvps.siteId, siteId), eq(eventRsvps.status, 'held'), eq(eventRsvps.stripeSessionId, sessionId)))
    .returning({ contentItemId: eventRsvps.contentItemId, occurrenceDate: eventRsvps.occurrenceDate })
  if (released) await promoteWaitlist(event, released.contentItemId, released.occurrenceDate)
}

/** A payment refunded from Stripe's own dashboard: the booking follows it. */
export async function applyStripeRefundToBookings(event: H3Event, paymentIntentId: string): Promise<void> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const row = await db.query.eventRsvps.findFirst({
    where: and(eq(eventRsvps.siteId, siteId), eq(eventRsvps.stripePaymentIntentId, paymentIntentId), eq(eventRsvps.paymentStatus, 'paid')),
  })
  if (!row) return
  await db.update(eventRsvps).set({ paymentStatus: 'refunded', updatedAt: new Date().toISOString() })
    .where(and(eq(eventRsvps.id, row.id), eq(eventRsvps.siteId, siteId)))
  if (row.status === 'cancelled') return
  // The refund has already happened, so there's nothing left for this to give back.
  await setRsvpStatus(event, row, 'cancelled', { refund: false })
  const series = await getRsvpEvent(db, siteId, row.contentItemId)
  if (series) await sendRsvpEmail(event, slotForRow(series, row), row, 'cancelled', 'card').catch(err => console.error('[event-rsvp] Refund email failed:', err))
}

// ── The hourly sweep ────────────────────────────────────────────────────────

/** A hold or offer whose time is up, on the site the event is for. */
export async function expireHold(event: H3Event, row: RsvpRow): Promise<void> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const now = new Date().toISOString()
  const [expired] = await db.update(eventRsvps)
    .set({ status: 'cancelled', cancelledAt: now, holdExpiresAt: null, updatedAt: now })
    .where(and(eq(eventRsvps.id, row.id), eq(eventRsvps.siteId, siteId), inArray(eventRsvps.status, ['held', 'offered']), lt(eventRsvps.holdExpiresAt, now)))
    .returning({ id: eventRsvps.id })
  if (!expired) return
  if (row.status === 'offered') {
    const series = await getRsvpEvent(db, siteId, row.contentItemId)
    if (series) await sendRsvpEmail(event, slotForRow(series, row), row, 'offer_expired').catch(err => console.error('[event-rsvp] Offer email failed:', err))
  }
  await promoteWaitlist(event, row.contentItemId, row.occurrenceDate)
}

/** One reminder (the first or the closer second). Claimed first, so two runs can't send it twice. */
export async function sendBookingReminder(event: H3Event, row: RsvpRow, kind: ReminderKind = 'first'): Promise<void> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const now = new Date().toISOString()
  const column = kind === 'first' ? eventRsvps.reminderSentAt : eventRsvps.secondReminderSentAt
  const [claimed] = await db.update(eventRsvps)
    .set(kind === 'first' ? { reminderSentAt: now } : { secondReminderSentAt: now })
    .where(and(eq(eventRsvps.id, row.id), eq(eventRsvps.siteId, siteId), eq(eventRsvps.status, 'confirmed'), sql`${column} is null`))
    .returning({ id: eventRsvps.id })
  if (!claimed) return
  const series = await getRsvpEvent(db, siteId, row.contentItemId)
  if (series) await sendRsvpEmail(event, slotForRow(series, row), row, 'reminder')
}
