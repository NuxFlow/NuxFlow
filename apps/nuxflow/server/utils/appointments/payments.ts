import type { H3Event } from 'h3'
import { and, eq, ne, sql } from 'drizzle-orm'
import { appointments } from '@nuxflow/db/schema'
import { useDb } from '../db'
import { requireSiteId } from '../site-context'
import { refundPayment } from '../orders'
import { announceAppointment, announceRequest, claim, liveStatus, notifyAppointmentTeam, siteDayCap, whenText } from './diary'
import { placeFor, sendAppointmentEmail } from './emails'

// ── Stripe ──────────────────────────────────────────────────────────────────

/**
 * The webhook: a paid checkout becomes a booking, or a refund if the time has gone or the
 * booking was cancelled meanwhile (a cancelled booking is never brought back). Safe twice.
 */
export async function settleAppointmentPayment(event: H3Event, payment: { appointmentId: string; sessionId: string; paymentIntentId: string | null; amount: number; currency: string }): Promise<void> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const row = await db.query.appointments.findFirst({ where: and(eq(appointments.id, payment.appointmentId), eq(appointments.siteId, siteId)) })
  if (!row || row.paymentStatus) return
  const now = new Date().toISOString()
  await db.update(appointments)
    .set({ paymentStatus: 'paid', amountPaid: payment.amount, currency: payment.currency, stripeSessionId: payment.sessionId, stripePaymentIntentId: payment.paymentIntentId, updatedAt: now })
    .where(and(eq(appointments.id, row.id), eq(appointments.siteId, siteId)))
  const paidRow = { ...row, paymentStatus: 'paid' as const, stripePaymentIntentId: payment.paymentIntentId }

  const target = liveStatus(row)
  if (row.status !== 'cancelled' && await claim(db, siteId, row.id, ['held', 'pending'], target, null, await siteDayCap(event, row))) {
    if (target === 'requested') {
      await announceRequest(event, { ...paidRow, status: 'requested' })
      return
    }
    const place = await placeFor(event, paidRow)
    await sendAppointmentEmail(event, { ...paidRow, status: 'confirmed' }, 'booked', place).catch(err => console.error('[appointments] Booked email failed:', err))
    notifyAppointmentTeam(event, `New appointment: ${row.serviceName}`, `${row.name} paid for ${whenText(row, place.timeZone, place.locale)}.`)
    announceAppointment(event, paidRow, 'booking.created')
    return
  }
  // Paid after the booking was cancelled, or after the time had gone to someone else.
  const wasCancelled = row.status === 'cancelled'
  if (payment.paymentIntentId) {
    await refundPayment(event, {
      paymentIntentId: payment.paymentIntentId,
      idempotencyKey: `appointment-taken-${row.id}`,
      reason: wasCancelled ? 'The appointment had been cancelled' : 'The time was no longer free',
    })
  }
  await db.update(appointments)
    .set({ status: 'cancelled', cancelledAt: sql`coalesce(${appointments.cancelledAt}, ${now})`, holdExpiresAt: null, paymentStatus: 'refunded', updatedAt: now })
    .where(and(eq(appointments.id, row.id), eq(appointments.siteId, siteId)))
  const email = wasCancelled ? sendAppointmentEmail(event, paidRow, 'cancelled', undefined, true) : sendAppointmentEmail(event, paidRow, 'no_slot_refunded')
  await email.catch(err => console.error('[appointments] Refund email failed:', err))
}

/** A checkout closed unpaid: the slot is let go. */
export async function releaseAppointmentCheckout(event: H3Event, appointmentId: string, sessionId: string): Promise<void> {
  const siteId = requireSiteId(event)
  const now = new Date().toISOString()
  await useDb(event).update(appointments)
    .set({ status: 'cancelled', cancelledAt: now, holdExpiresAt: null, updatedAt: now })
    .where(and(eq(appointments.id, appointmentId), eq(appointments.siteId, siteId), eq(appointments.status, 'held'), eq(appointments.stripeSessionId, sessionId)))
}

/** Money went back in full (here or in Stripe's dashboard): the appointment is cancelled. */
export async function applyRefundToAppointments(event: H3Event, paymentIntentId: string): Promise<void> {
  const siteId = requireSiteId(event)
  const now = new Date().toISOString()
  await useDb(event).update(appointments)
    .set({ status: 'cancelled', paymentStatus: 'refunded', cancelledAt: sql`coalesce(${appointments.cancelledAt}, ${now})`, updatedAt: now })
    .where(and(eq(appointments.siteId, siteId), eq(appointments.stripePaymentIntentId, paymentIntentId), ne(appointments.status, 'draft')))
}
