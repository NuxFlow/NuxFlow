import type { H3Event } from 'h3'
import { and, eq, sql } from 'drizzle-orm'
import { appointments } from '@nuxflow/db/schema'
import { useDb } from '../db'
import { publicPathForItem } from '../seo'
import { requireSiteId } from '../site-context'
import { resolveStripeProvider } from '../payments/resolve'
import { refundPayment } from '../orders'
import type { AppointmentLinkResult } from '../../../shared/lib/booking-types'
import { cancelRow } from './booking'
import { announceAppointment, announceRequest, claim, liveStatus, notifyAppointmentTeam, siteDayCap, whenText } from './diary'
import { placeFor, sendAppointmentEmail } from './emails'
import { hasStoppedFollowUps } from './reminders'
import { type AppointmentRow, type AppointmentLinkPurpose, verifyAppointmentToken } from './shared'

// ── Links from emails ───────────────────────────────────────────────────────

async function rowFromLink(event: H3Event, purpose: AppointmentLinkPurpose, id: string, token: string): Promise<AppointmentRow | null> {
  const siteId = requireSiteId(event)
  if (!(await verifyAppointmentToken(purpose, siteId, id, token))) return null
  return (await useDb(event).query.appointments.findFirst({ where: and(eq(appointments.id, id), eq(appointments.siteId, siteId)) })) ?? null
}

/** What a visitor cancelling now would get back. The organiser cancelling always refunds. */
export function appointmentCancelTerms(row: Pick<AppointmentRow, 'paymentStatus' | 'startsAt' | 'cancelHours' | 'status'>, now: Date = new Date()): { refund: boolean; tooLate: boolean } {
  if (row.paymentStatus !== 'paid') return { refund: false, tooLate: false }
  // Withdrawing a request the business hasn't accepted yet: nothing was agreed, so all of it back.
  if (row.status === 'requested') return { refund: true, tooLate: false }
  const deadline = Date.parse(row.startsAt) - row.cancelHours * 3_600_000
  const inTime = now.getTime() < deadline
  return { refund: inTime, tooLate: !inTime }
}

async function result(event: H3Event, row: AppointmentRow, status: AppointmentLinkResult['status'], extra: Partial<AppointmentLinkResult> = {}): Promise<AppointmentLinkResult> {
  const place = await placeFor(event, row)
  return {
    status,
    service: row.serviceName,
    when: whenText(row, place.timeZone, place.locale),
    path: place.slug ? publicPathForItem({ slug: place.slug }, place.locale) : '/',
    ...extra,
  }
}

/** What the cancel page shows before the button is pressed. Null for a bad link. */
export async function describeAppointmentLink(event: H3Event, purpose: 'confirm' | 'cancel' | 'stop-follow-up', id: string, token: string) {
  const row = await rowFromLink(event, purpose, id, token)
  if (!row) return null
  if (purpose === 'stop-follow-up') return result(event, row, row.status, { stopped: await hasStoppedFollowUps(useDb(event), row) })
  const terms = appointmentCancelTerms(row)
  return result(event, row, row.status, purpose === 'cancel' ? terms : {})
}

/** The button on the emailed confirm page. Null for a bad link. */
export async function confirmAppointment(event: H3Event, id: string, token: string): Promise<AppointmentLinkResult | null> {
  const row = await rowFromLink(event, 'confirm', id, token)
  if (!row) return null
  // A second click is fine, and an old link must not undo a cancellation.
  if (row.status !== 'pending') return result(event, row, row.status)
  if (Date.parse(row.startsAt) <= Date.now()) return result(event, row, 'taken')
  const db = useDb(event)
  // Even past its hour the time is theirs if nobody else has taken it since.
  const target = liveStatus(row)
  if (!(await claim(db, row.siteId, row.id, ['pending'], target, null, await siteDayCap(event, row)))) {
    await cancelRow(db, row.siteId, row.id)
    return result(event, row, 'taken')
  }
  if (target === 'requested') {
    const requested = { ...row, status: 'requested' as const }
    await announceRequest(event, requested)
    return result(event, requested, 'requested')
  }
  const fresh = { ...row, status: 'confirmed' as const }
  const place = await placeFor(event, fresh)
  await sendAppointmentEmail(event, fresh, 'booked', place).catch(err => console.error('[appointments] Booked email failed:', err))
  notifyAppointmentTeam(event, `New appointment: ${row.serviceName}`, `${row.name}, ${whenText(row, place.timeZone, place.locale)}.`)
  announceAppointment(event, fresh, 'booking.created')
  return result(event, fresh, 'confirmed')
}

/** "Stop these emails", from a thank-you: no more of them to this address. Null for a bad link. */
export async function stopFollowUpsByLink(event: H3Event, id: string, token: string): Promise<AppointmentLinkResult | null> {
  const row = await rowFromLink(event, 'stop-follow-up', id, token)
  if (!row) return null
  await useDb(event).update(appointments)
    .set({ followUpOptOutAt: sql`coalesce(${appointments.followUpOptOutAt}, ${new Date().toISOString()})` })
    .where(and(eq(appointments.id, row.id), eq(appointments.siteId, row.siteId)))
  return result(event, row, row.status, { stopped: true })
}

/** The visitor's own cancel. Refunds when the service's rule allows. Null for a bad link. */
export async function cancelAppointmentByLink(event: H3Event, id: string, token: string): Promise<AppointmentLinkResult | null> {
  const row = await rowFromLink(event, 'cancel', id, token)
  if (!row) return null
  if (row.status === 'cancelled' || row.status === 'draft') return result(event, row, 'cancelled')
  if (Date.parse(row.startsAt) <= Date.now()) return result(event, row, row.status, { tooLate: true })
  const { refund } = appointmentCancelTerms(row)
  const refunded = await cancelWithRefund(event, row, refund, 'Cancelled by the customer')
  await sendAppointmentEmail(event, row, 'cancelled_by_you', undefined, refunded).catch(err => console.error('[appointments] Cancel email failed:', err))
  const place = await placeFor(event, row)
  notifyAppointmentTeam(event, row.status === 'requested' ? `Appointment request withdrawn: ${row.serviceName}` : `Appointment cancelled: ${row.serviceName}`, `${row.name} ${row.status === 'requested' ? 'withdrew their request for' : 'cancelled'} ${whenText(row, place.timeZone, place.locale)}.`)
  return result(event, { ...row, status: 'cancelled' }, 'cancelled', { refund: refunded })
}

/** Refund (when asked and paid) first, so a refused refund leaves the booking as it was. */
export async function cancelWithRefund(event: H3Event, row: AppointmentRow, refund: boolean, reason: string): Promise<boolean> {
  const db = useDb(event)
  let refunded = false
  if (refund && row.paymentStatus === 'paid' && row.stripePaymentIntentId) {
    await refundPayment(event, { paymentIntentId: row.stripePaymentIntentId, idempotencyKey: `appointment-cancel-${row.id}`, reason })
    refunded = true
  }
  // Someone leaving part-way through paying: close the checkout, so it can't still take their
  // money for a time they've given up. If it was paid after all, the webhook refunds it.
  if (row.status === 'held' && row.stripeSessionId) {
    const stripe = await resolveStripeProvider(event)
    await stripe?.expireCheckoutSession(row.stripeSessionId).catch(() => null)
  }
  const now = new Date().toISOString()
  await db.update(appointments)
    .set({ status: 'cancelled', cancelledAt: now, holdExpiresAt: null, ...(refunded ? { paymentStatus: 'refunded' as const } : {}), updatedAt: now })
    .where(and(eq(appointments.id, row.id), eq(appointments.siteId, row.siteId)))
  if (row.status === 'confirmed') announceAppointment(event, row, 'booking.cancelled')
  return refunded
}
