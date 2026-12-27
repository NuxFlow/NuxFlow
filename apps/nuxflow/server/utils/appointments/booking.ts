import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { appointments } from '@nuxflow/db/schema'
import type { HeldIntake } from '@nuxflow/db/schema'
import { addDays, todayIn, utcToZoned, zonedToUtc } from '@nuxflow/canvas/events'
import { useDb, type Db } from '../db'
import { isValidTimeZone } from '../../../shared/lib/site-locale'
import { getBusyCalendar } from '../appointment-busy-calendar'
import { getBusinessInfo } from '../business'
import { normalizeEmail } from '../mailing-list'
import { publicPathForItem } from '../seo'
import { getStripeProvider } from '../payments/resolve'
import { bookingOrigin, bookingPaymentsReady } from '../class-passes'
import { withPendingOrder } from '../orders'
import { httpError, validationError } from '../response'
import { toMinorUnits } from '../../../shared/lib/money'
import { freeTimes } from '../../../shared/lib/appointments'
import type { BookingAnswer } from '../../../shared/lib/booking-types'
import { announceAppointment, announceRequest, canEmail, claim, dayCapFor, notifyAppointmentTeam, whenText } from './diary'
import { sendAppointmentEmail } from './emails'
import type { ServiceContext } from './service'
import { type AppointmentRow, CHECKOUT_HOLD_MS, APPOINTMENT_CHECKOUT_MINUTES, CONFIRM_HOLD_MS, getAppointmentSettings, hoursFor } from './shared'

export interface BookingInput {
  start: string
  name: string
  email: string
  phone?: string
  note?: string
  /** Intake-form answers, saved as a submission once the appointment is confirmed. */
  intake?: HeldIntake | null
  /** The visitor's browser time zone; kept only for a `visitorTime` (online) service. */
  timeZone?: string
  /** Ticked "don't send me the thank-you email". */
  noFollowUp?: boolean
}

/** Books a time. The start must be one the block offers; the slot is taken atomically. */
export async function bookAppointment(event: H3Event, ctx: ServiceContext, input: BookingInput): Promise<BookingAnswer> {
  const db = useDb(event)
  const { siteId, service } = ctx
  const now = new Date()
  const startDate = new Date(input.start)
  if (Number.isNaN(startDate.getTime())) validationError('Please choose a time.')
  const startIso = startDate.toISOString()
  const date = utcToZoned(startIso, ctx.timeZone).slice(0, 10)
  const today = todayIn(ctx.timeZone, now)
  if (date < today || date > addDays(today, service.daysAhead)) validationError('That time can\'t be booked.')

  // The time must be one the hours, notice, and imported busy calendar allow; DB overlaps are decided below.
  const [settings, business, calendar] = await Promise.all([getAppointmentSettings(event), getBusinessInfo(event), getBusyCalendar(event)])
  const offered = freeTimes({ date, hours: hoursFor(settings, business, date), service, busy: calendar.busy, now, toUtc: w => zonedToUtc(w, ctx.timeZone) })
  const slot = offered.find(t => t.start === startIso)
  if (!slot) validationError('That time can\'t be booked. Please choose another.')

  const paid = Boolean(service.price)
  if (paid && !(await bookingPaymentsReady(event))) httpError({ status: 503, message: 'Online payments aren\'t available right now.' })
  const withEmail = await canEmail(event)

  const id = ulid()
  const email = normalizeEmail(input.email)
  const name = input.name.trim().slice(0, 100)
  const blockedUntil = new Date(Date.parse(slot!.end) + service.buffer * 60_000).toISOString()
  await db.insert(appointments).values({
    id,
    siteId,
    contentItemId: ctx.page.sourceItemId ?? ctx.page.id,
    blockId: ctx.blockId,
    serviceName: service.name,
    startsAt: slot!.start,
    endsAt: slot!.end,
    blockedUntil,
    email,
    name,
    phone: (input.phone ?? '').trim().slice(0, 40),
    note: (input.note ?? '').trim().slice(0, 1000),
    status: 'draft',
    price: service.price,
    currency: paid ? service.currency : null,
    cancelHours: service.cancelHours,
    needsApproval: service.approval,
    intake: input.intake ?? null,
    followUpOptOutAt: input.noFollowUp ? now.toISOString() : null,
    visitorTimeZone: service.visitorTime && input.timeZone && isValidTimeZone(input.timeZone) && input.timeZone !== ctx.timeZone ? input.timeZone : null,
  })

  const target = paid ? 'held' : withEmail ? 'pending' : service.approval ? 'requested' : 'confirmed'
  const holdMs = paid ? CHECKOUT_HOLD_MS : withEmail ? CONFIRM_HOLD_MS : null
  if (!(await claim(db, siteId, id, ['draft'], target, holdMs, dayCapFor(settings, slot!.start, ctx.timeZone)))) {
    await db.delete(appointments).where(and(eq(appointments.id, id), eq(appointments.siteId, siteId)))
    httpError({ status: 409, message: 'Sorry, that time has just been taken. Please choose another.' })
  }
  const row = (await db.query.appointments.findFirst({ where: and(eq(appointments.id, id), eq(appointments.siteId, siteId)) }))!
  const when = whenText(row, ctx.timeZone, ctx.locale)

  if (paid) {
    try {
      return { status: 'checkout', id, url: await openCheckout(event, ctx, row, when) }
    }
    catch (err) {
      console.error('[appointments] Checkout failed:', err)
      await cancelRow(db, siteId, id)
      httpError({ status: 502, message: 'We couldn\'t reach the payment provider. Please try again in a few minutes.' })
    }
  }

  if (!withEmail && row.status === 'requested') {
    await announceRequest(event, row, { timeZone: ctx.timeZone, locale: ctx.locale, slug: ctx.page.slug, location: ctx.service.location, joinLink: ctx.service.joinLink })
    return { status: 'requested', id }
  }
  if (!withEmail) {
    notifyAppointmentTeam(event, `New appointment: ${service.name}`, `${name}, ${when}.`)
    announceAppointment(event, row, 'booking.created')
    return { status: 'confirmed', id }
  }

  try {
    await sendAppointmentEmail(event, row, 'confirm', { timeZone: ctx.timeZone, locale: ctx.locale, slug: ctx.page.slug, location: ctx.service.location, joinLink: ctx.service.joinLink })
  }
  catch (err) {
    console.error('[appointments] Confirmation email failed:', err)
    await cancelRow(db, siteId, id)
    httpError({ status: 502, message: 'We couldn\'t send your confirmation email. Please try again in a few minutes.' })
  }
  await db.update(appointments).set({ confirmSentAt: now.toISOString() }).where(and(eq(appointments.id, id), eq(appointments.siteId, siteId)))
  return { status: 'pending', id }
}

export async function cancelRow(db: Db, siteId: string, id: string): Promise<void> {
  const now = new Date().toISOString()
  await db.update(appointments)
    .set({ status: 'cancelled', cancelledAt: now, holdExpiresAt: null, updatedAt: now })
    .where(and(eq(appointments.id, id), eq(appointments.siteId, siteId)))
}

async function openCheckout(event: H3Event, ctx: ServiceContext, row: AppointmentRow, when: string): Promise<string> {
  const stripe = await getStripeProvider(event)
  const origin = bookingOrigin(event)
  const currency = row.currency || 'GBP'
  const order = {
    email: row.email,
    name: row.name,
    currency,
    lines: [{ kind: 'appointment' as const, refId: row.contentItemId, recordId: row.id, name: row.serviceName, description: when, quantity: 1, unitMinor: toMinorUnits(row.price ?? 0, currency) }],
  }
  const session = await withPendingOrder(event, order, ({ id: orderId }) => stripe.createPaymentCheckout({
    customerEmail: row.email,
    item: { name: row.serviceName, description: when, amount: row.price ?? 0, currency, quantity: 1 },
    successUrl: `${origin}/booking/thanks?type=${row.needsApproval ? 'appointment-request' : 'appointment'}`,
    cancelUrl: `${origin}${publicPathForItem({ slug: ctx.page.slug }, ctx.locale)}`,
    metadata: { nuxflowKind: 'appointment', siteId: ctx.siteId, appointmentId: row.id, orderId },
    expiresInMinutes: APPOINTMENT_CHECKOUT_MINUTES,
  }))
  await useDb(event).update(appointments)
    .set({ stripeSessionId: session.id, updatedAt: new Date().toISOString() })
    .where(and(eq(appointments.id, row.id), eq(appointments.siteId, ctx.siteId)))
  if (!session.url) throw new Error('Stripe returned no checkout address')
  return session.url
}
