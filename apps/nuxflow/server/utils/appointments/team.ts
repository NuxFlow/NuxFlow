import type { H3Event } from 'h3'
import { and, asc, desc, eq, gte, inArray, lt, ne, notInArray, or, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { appointments, sites } from '@nuxflow/db/schema'
import { zonedToUtc } from '@nuxflow/canvas/events'
import { useDb, type Db } from '../db'
import { getBusyCalendar } from '../appointment-busy-calendar'
import { normalizeEmail } from '../mailing-list'
import { requireSiteId } from '../site-context'
import { refundPayment } from '../orders'
import { httpError, notFound, validationError } from '../response'
import type { AdminAppointmentList } from '../../../shared/lib/booking-types'
import { announceAppointment, canEmail, claim, isLiveAppointment, notifyAppointmentTeam, whenText } from './diary'
import { placeFor, sendAppointmentEmail } from './emails'
import { cancelWithRefund } from './links'
import { type AppointmentRow, getAppointmentSettings, staffCalendarLink } from './shared'

// ── The team ────────────────────────────────────────────────────────────────

export async function listAppointments(event: H3Event, scope: 'upcoming' | 'past'): Promise<AdminAppointmentList> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const now = new Date().toISOString()
  const rows = await db.query.appointments.findMany({
    where: and(
      eq(appointments.siteId, siteId),
      ne(appointments.status, 'draft'),
      scope === 'upcoming' ? gte(appointments.endsAt, now) : lt(appointments.endsAt, now),
      // Unconfirmed ones whose time ran out are clutter.
      or(inArray(appointments.status, ['confirmed', 'cancelled']), isLiveAppointment(now)),
    ),
    orderBy: scope === 'upcoming' ? [asc(appointments.startsAt)] : [desc(appointments.startsAt)],
    limit: 300,
  })
  const [site, calendar, calendarFeedUrl, settings] = await Promise.all([
    db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { timezone: true, locale: true } }),
    getBusyCalendar(event),
    staffCalendarLink(event, siteId),
    getAppointmentSettings(event),
  ])
  const timeZone = site?.timezone || 'UTC'
  return {
    timeZone,
    followUp: settings.followUp.enabled,
    calendarFeedUrl,
    busyCalendarUrl: calendar.url,
    busyCalendarSyncedAt: calendar.syncedAt,
    busyCalendarError: calendar.error,
    importedBusyCount: calendar.busy.length,
    appointments: rows.map(r => ({
      id: r.id,
      service: r.serviceName,
      startsAt: r.startsAt,
      when: whenText(r, timeZone, site?.locale || 'en'),
      name: r.name,
      email: r.email,
      phone: r.phone,
      note: r.note,
      // The query leaves drafts out.
      status: r.status as Exclude<typeof r.status, 'draft'>,
      price: r.price,
      currency: r.currency,
      paymentStatus: r.paymentStatus,
      attendance: r.attendance ?? null,
    })),
  }
}

/** The organiser cancels: always refunds what was paid. */
export async function cancelAppointmentByTeam(event: H3Event, id: string): Promise<{ refunded: boolean }> {
  const siteId = requireSiteId(event)
  const row = await useDb(event).query.appointments.findFirst({ where: and(eq(appointments.id, id), eq(appointments.siteId, siteId)) })
  if (!row) throw notFound('This appointment was not found.')
  if (row.status === 'cancelled' || row.status === 'draft') return { refunded: false }
  const refunded = await cancelWithRefund(event, row, true, 'Cancelled by the business')
  if (row.email) {
    await sendAppointmentEmail(event, row, 'cancelled', undefined, refunded).catch(err => console.error('[appointments] Cancel email failed:', err))
  }
  return { refunded }
}

/** Erases a single appointment record (GDPR erasure). Refuses active paid bookings until cancelled/refunded. */
export async function eraseAppointmentByTeam(event: H3Event, id: string): Promise<void> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const row = await db.query.appointments.findFirst({
    where: and(eq(appointments.id, id), eq(appointments.siteId, siteId)),
    columns: { id: true, status: true, paymentStatus: true },
  })
  if (!row) throw notFound('This appointment was not found.')
  if (row.status !== 'cancelled' && row.paymentStatus === 'paid') {
    throw httpError({ status: 409, message: 'This person has paid for their appointment. Cancel it first so they get refunded.' })
  }
  await db.delete(appointments).where(and(eq(appointments.id, id), eq(appointments.siteId, siteId)))
}

/**
 * Staff confirms a pending booking on the customer's behalf (they called instead of clicking
 * the link), or approves a request.
 */
export async function confirmAppointmentByTeam(event: H3Event, id: string): Promise<{ status: AppointmentRow['status'] }> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const row = await db.query.appointments.findFirst({ where: and(eq(appointments.id, id), eq(appointments.siteId, siteId)) })
  if (!row) throw notFound('This appointment was not found.')
  if (row.status === 'confirmed') return { status: 'confirmed' }
  if (row.status !== 'pending' && row.status !== 'requested') throw httpError({ status: 409, message: 'Only appointments waiting for confirmation or approval can be confirmed.' })
  if (Date.parse(row.startsAt) <= Date.now()) throw httpError({ status: 409, message: 'This appointment\'s time has already passed.' })

  if (!(await claim(db, siteId, row.id, ['pending', 'requested'], 'confirmed', null))) {
    throw httpError({ status: 409, message: 'That time has since been taken by another booking.' })
  }
  const fresh = { ...row, status: 'confirmed' as const }
  if (row.email) {
    await sendAppointmentEmail(event, fresh, 'booked').catch(err => console.error('[appointments] Booked email failed:', err))
  }
  announceAppointment(event, fresh, 'booking.created')
  return { status: 'confirmed' }
}

/**
 * Staff declines a request: cancelled, refunded in full when paid, and the customer emailed
 * (with the team's message, when given). Only requests: a booking is cancelled, not declined.
 */
export async function declineAppointmentByTeam(event: H3Event, id: string, message = ''): Promise<{ refunded: boolean }> {
  const siteId = requireSiteId(event)
  const row = await useDb(event).query.appointments.findFirst({ where: and(eq(appointments.id, id), eq(appointments.siteId, siteId)) })
  if (!row) throw notFound('This appointment was not found.')
  if (row.status === 'cancelled') return { refunded: false }
  if (row.status !== 'requested') throw httpError({ status: 409, message: 'Only requests can be declined. Cancel a booking instead.' })
  const refunded = await cancelWithRefund(event, row, true, 'Declined by the business')
  if (row.email) {
    await sendAppointmentEmail(event, row, 'declined', undefined, refunded, undefined, message.trim().slice(0, 1000))
      .catch(err => console.error('[appointments] Decline email failed:', err))
  }
  return { refunded }
}

/**
 * Hourly: a request nobody answered before it started is cancelled and refunded, and the
 * customer told. Claimed by the status change, so it runs once.
 */
export async function expireAppointmentRequest(event: H3Event, row: AppointmentRow): Promise<boolean> {
  const db = useDb(event)
  const now = new Date().toISOString()
  const [claimed] = await db.update(appointments)
    .set({ status: 'cancelled', cancelledAt: now, holdExpiresAt: null, updatedAt: now })
    .where(and(eq(appointments.id, row.id), eq(appointments.siteId, row.siteId), eq(appointments.status, 'requested'), lt(appointments.startsAt, now)))
    .returning({ id: appointments.id })
  if (!claimed) return false
  let refunded = false
  if (row.paymentStatus === 'paid' && row.stripePaymentIntentId) {
    try {
      await refundPayment(event, { paymentIntentId: row.stripePaymentIntentId, idempotencyKey: `appointment-cancel-${row.id}`, reason: 'The request was not answered in time' })
      await db.update(appointments).set({ paymentStatus: 'refunded' }).where(and(eq(appointments.id, row.id), eq(appointments.siteId, row.siteId)))
      refunded = true
    }
    catch (err) {
      // The request is gone either way; the team is told to refund by hand.
      console.error(`[appointments] Refund for expired request ${row.id} failed:`, err)
    }
  }
  if (row.email) await sendAppointmentEmail(event, row, 'request_expired', undefined, refunded).catch(err => console.error('[appointments] Expiry email failed:', err))
  const place = await placeFor(event, row)
  const unrefunded = row.paymentStatus === 'paid' && !refunded ? ' The refund failed: please refund them from Orders.' : ''
  notifyAppointmentTeam(event, `Appointment request expired: ${row.serviceName}`, `${row.name}'s request for ${whenText(row, place.timeZone, place.locale)} wasn't answered before it started, so it was cancelled${refunded ? ' and refunded' : ''}.${unrefunded}`, 'appointment.requested')
  return true
}

/** Requests whose time has come with no answer, across every open site. */
export async function dueExpiredRequests(db: Db, limit = 100): Promise<AppointmentRow[]> {
  const closed = db.select({ id: sites.id }).from(sites).where(or(eq(sites.status, 'suspended'), sql`${sites.moveState} is not null`))
  return db.query.appointments.findMany({
    where: and(eq(appointments.status, 'requested'), lt(appointments.startsAt, new Date().toISOString()), notInArray(appointments.siteId, closed)),
    orderBy: [asc(appointments.startsAt)],
    limit,
  })
}

export interface ManualBookingInput {
  serviceName: string
  /** YYYY-MM-DD in site timezone */
  date: string
  /** HH:MM in site timezone */
  time: string
  /** Minutes (5..480) */
  duration: number
  /** Minutes kept free after (0..240) */
  buffer?: number
  name: string
  email?: string
  phone?: string
  note?: string
  sendEmail?: boolean
  /** They'd rather not have the thank-you email. */
  noFollowUp?: boolean
}

/** Adds an appointment by hand (phone/walk-in booking). Atomically prevents double-booking. */
export async function bookAppointmentByTeam(event: H3Event, input: ManualBookingInput): Promise<{ id: string; status: 'confirmed' }> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const site = await db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { timezone: true, locale: true } })
  const timeZone = site?.timezone || 'UTC'
  const startIso = zonedToUtc(`${input.date}T${input.time}`, timeZone)
  if (!startIso) validationError('Please enter a valid date and time.')

  const startMs = Date.parse(startIso)
  const endMs = startMs + input.duration * 60_000
  const bufferMs = (input.buffer ?? 0) * 60_000
  const id = ulid()
  const email = input.email?.trim() ? normalizeEmail(input.email) : ''
  const name = input.name.trim().slice(0, 100)
  const serviceName = input.serviceName.trim().slice(0, 120)

  await db.insert(appointments).values({
    id,
    siteId,
    contentItemId: 'manual',
    blockId: 'manual',
    serviceName,
    startsAt: new Date(startMs).toISOString(),
    endsAt: new Date(endMs).toISOString(),
    blockedUntil: new Date(endMs + bufferMs).toISOString(),
    email,
    name,
    phone: (input.phone ?? '').trim().slice(0, 40),
    note: (input.note ?? '').trim().slice(0, 1000),
    status: 'draft',
    price: null,
    currency: null,
    cancelHours: 0,
    followUpOptOutAt: input.noFollowUp ? new Date().toISOString() : null,
  })

  if (!(await claim(db, siteId, id, ['draft'], 'confirmed', null))) {
    await db.delete(appointments).where(and(eq(appointments.id, id), eq(appointments.siteId, siteId)))
    throw httpError({ status: 409, message: 'That time overlaps an existing booking.' })
  }

  if (input.sendEmail !== false && email && (await canEmail(event))) {
    const row = (await db.query.appointments.findFirst({ where: and(eq(appointments.id, id), eq(appointments.siteId, siteId)) }))!
    await sendAppointmentEmail(event, row, 'booked', { timeZone, locale: site?.locale || 'en', slug: '', location: '', joinLink: null })
      .catch(err => console.error('[appointments] Booked email failed:', err))
  }
  announceAppointment(event, { id, siteId, serviceName, startsAt: new Date(startMs).toISOString(), endsAt: new Date(endMs).toISOString(), name, email }, 'booking.created')
  return { id, status: 'confirmed' }
}
