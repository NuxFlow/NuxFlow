import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { eventRsvps } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { writeAuditLog } from '../../../utils/audit'
import { announceBooking } from '../../../utils/event-rsvp/visitor'
import { emailOrganiserChange, setRsvpStatus } from '../../../utils/event-rsvp/organiser'
import { getRsvpEvent, slotOf } from '../../../utils/event-rsvp/slots'
import { resolveStripeProvider } from '../../../utils/payments/resolve'
import { setAttendance } from '../../../utils/bookings-today'

const bodySchema = z.object({
  status: z.enum(['confirmed', 'waitlist', 'cancelled']).optional(),
  paymentStatus: z.enum(['paid']).optional(),
  // Whether they came: on its own, never with the others.
  attendance: z.enum(['attended', 'no_show']).nullable().optional(),
}).refine(b => b.status !== undefined || b.paymentStatus !== undefined || b.attendance !== undefined, {
  message: 'Provide status, paymentStatus or attendance',
})

// The organiser moves someone: off the waitlist (even past the capacity), back onto it, or
// off the list. The person is told by email. Cancelling always gives back what they paid,
// whatever the event's own cancellation rule says: that rule is for people cancelling themselves.
// Organisers can also mark an unpaid booking as paid at the door, and whether someone came.
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const rsvpId = getRouterParam(event, 'id')!
  const { status, paymentStatus, attendance } = await parseBody(event, bodySchema)

  const row = await db.query.eventRsvps.findFirst({
    where: and(eq(eventRsvps.id, rsvpId), eq(eventRsvps.siteId, siteId)),
  })
  const item = await getRsvpEvent(db, siteId, row?.contentItemId ?? '')
  if (!row || !item) notFound('That booking was not found.')

  if (attendance !== undefined && !status && !paymentStatus) {
    if (row.status !== 'confirmed') conflict('Only someone who is coming can be marked as there or not.')
    const result = await setAttendance(event, 'event', row.id, attendance)
    await writeAuditLog(event, userId, { action: 'update', resource: 'event_rsvp', resourceId: row.id, before: { attendance: row.attendance }, after: { attendance } })
    return { id: row.id, status: row.status, attendance: result.attendance }
  }

  if (paymentStatus === 'paid' && !status) {
    if (row.status === 'cancelled') conflict('Cannot mark a cancelled booking as paid.')
    if (row.paymentStatus === 'paid') return { id: row.id, status: row.status, paymentStatus: 'paid', paymentMethod: row.paymentMethod }
    const now = new Date().toISOString()
    const amountPaid = (item.eventPrice ?? 0) * row.seats
    const currency = item.eventCurrency || 'USD'
    const nextStatus = (row.status === 'pending' || row.status === 'held' || row.status === 'offered') ? 'confirmed' : row.status
    // Paid in person while a card checkout was still open: close it, so they can't pay twice.
    if (row.status === 'held' && row.stripeSessionId) {
      const stripe = await resolveStripeProvider(event)
      await stripe?.expireCheckoutSession(row.stripeSessionId).catch(() => null)
    }
    await db.update(eventRsvps)
      .set({
        status: nextStatus,
        paymentStatus: 'paid',
        paymentMethod: 'door',
        amountPaid,
        currency,
        holdExpiresAt: nextStatus === 'confirmed' ? null : row.holdExpiresAt,
        confirmedAt: nextStatus === 'confirmed' ? (row.confirmedAt ?? now) : row.confirmedAt,
        updatedAt: now,
      })
      .where(and(eq(eventRsvps.id, row.id), eq(eventRsvps.siteId, siteId)))
    if (nextStatus === 'confirmed' && row.status !== 'confirmed') announceBooking(event, item, row, 'booking.created')
    await writeAuditLog(event, userId, {
      action: 'update',
      resource: 'event_rsvp',
      resourceId: row.id,
      before: { status: row.status, paymentStatus: row.paymentStatus, paymentMethod: row.paymentMethod },
      after: { status: nextStatus, paymentStatus: 'paid', paymentMethod: 'door', amountPaid, currency },
    })
    return { id: row.id, status: nextStatus, paymentStatus: 'paid', paymentMethod: 'door', amountPaid, currency }
  }

  const targetStatus = status!
  if (row.status === targetStatus) return { id: row.id, status: targetStatus }
  if (targetStatus === 'waitlist' && row.paymentStatus === 'paid') {
    conflict('This person has paid for their place. Cancel it instead, so they get their money back.')
  }

  const refund = await setRsvpStatus(event, row, targetStatus, { refund: true })
  const slot = slotOf(item, row.occurrenceDate) ?? { ...item, occurrenceDate: row.occurrenceDate, eventStartAt: row.startsAt ?? item.eventStartAt, eventEndAt: null }
  await emailOrganiserChange(event, slot, row, targetStatus, refund)
  await writeAuditLog(event, userId, { action: 'update', resource: 'event_rsvp', resourceId: row.id, before: { status: row.status }, after: { status: targetStatus, refund } })
  return { id: row.id, status: targetStatus, refund }
})
