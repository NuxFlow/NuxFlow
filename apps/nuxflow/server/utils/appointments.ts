import { useRuntimeConfig } from 'nitropack/runtime'
import type { H3Event } from 'h3'
import { and, asc, desc, eq, gt, gte, inArray, lt, ne, notInArray, or, sql, type SQL } from 'drizzle-orm'
import { ulid } from 'ulid'
import { appointments, contentItems, sites } from '@nuxflow/db/schema'
import type { HeldIntake } from '@nuxflow/db/schema'
import { releaseHeldIntake } from './booking-intake'
import { reminderDueSql, reminderWindowEnd, type ReminderKind } from './booking-reminder-sql'
import { addDays, formatEventWhen, todayIn, utcToZoned, zonedToUtc } from '@nuxflow/canvas/events'
import { slotsOn, type BusinessInfo } from '@nuxflow/canvas/business'
import { useDb, type Db } from './db'
import { resolveSetting, resolveStringSetting, saveSetting } from './settings'
import { randomToken } from '../../shared/lib/base64'
import { isValidTimeZone } from '../../shared/lib/site-locale'
import { getBusyCalendar } from './appointment-busy-calendar'
import { getBusinessInfo } from './business'
import { findPublishedPage, parseLocalePath } from './public-page'
import { checkContentAccess } from './content-access'
import { loadEmailConfig } from './email'
import { sendTemplatedEmail } from './email-template'
import { normalizeEmail } from './mailing-list'
import { notifySiteRole } from './notify'
import { publicPathForItem } from './seo'
import { requireSiteId } from './site-context'
import { waitUntil } from './cf-env'
import { queuePluginHook } from './plugin-hooks'
import { hmacSha256Hex, constantTimeEqualHex } from './webhook-crypto'
import { getStripeProvider, resolveStripeProvider } from './payments/resolve'
import { bookingOrigin, bookingPaymentsReady } from './class-passes'
import { refundPayment, withPendingOrder } from './orders'
import { httpError, notFound, validationError } from './response'
import { toMinorUnits } from '../../shared/lib/money'
import {
  WEEKDAYS,
  FOLLOW_UP_MAX_HOURS,
  countByDate,
  formatDuration,
  freeTimes,
  isDayOff,
  parseAppointmentSettings,
  parseService,
  subtractBlockedTimes,
  weekdayOf,
  type AppointmentFollowUp,
  type AppointmentService,
  type AppointmentSettings,
  type Busy,
  type TimeRange,
} from '../../shared/lib/appointments'
import type { AdminAppointmentList, AppointmentFreeTimes, AppointmentLinkResult, BookingAnswer, PublicService } from '../../shared/lib/booking-types'

export type { AppointmentLinkResult, BookingAnswer, PublicService }

/**
 * One-to-one appointments: a visitor picks a free time from an Appointment block and books
 * it. One diary per site — nothing live overlaps, including each appointment's gap after it.
 *
 * Free: the slot is kept while the visitor confirms by the emailed link (`pending`), so a
 * made-up address can't fill the diary for long. With no email provider the booking is
 * confirmed at once. Paid (Stripe, card only): the slot is kept while they're at Stripe
 * (`held`) and the webhook confirms it; a payment that lands after the slot has gone is
 * refunded. Cancelling follows the service's refund rule; the organiser cancelling always
 * refunds. A slot is taken by inserting a `draft` row and then one conditional UPDATE that
 * only succeeds if nothing live overlaps, so two people can't get the same time.
 *
 * The service is the block's props on the published page, read again at booking — a visitor
 * can't send their own price — and copied onto the row.
 *
 * Request mode (the service's `approval`, copied to `needs_approval`): once the visitor has
 * confirmed their address or paid, the row is `requested` instead of `confirmed`. It keeps
 * the time like a booking until the team approves it (→ `confirmed`, the usual booked email
 * and hooks) or declines it (→ `cancelled`, refunded in full). A request nobody answered by
 * the time it starts is cancelled and refunded by the hourly sweep (`expireAppointmentRequest()`).
 */

export const APPOINTMENT_SETTINGS_KEY = 'appointments.settings'
export const APPOINTMENT_BLOCK = 'canvas-appointment'

/**
 * How long a free booking keeps its slot while waiting for the emailed link. Short, because
 * anyone can type any address: a longer hold let a bot keep a diary looking full.
 */
const CONFIRM_HOLD_MS = 15 * 60_000
/** How long a visitor has at Stripe (its minimum is 30 minutes). */
const CHECKOUT_MINUTES = 31
const CHECKOUT_HOLD_MS = (CHECKOUT_MINUTES + 5) * 60_000
/** Days of free times the block gets per request. */
const DAYS_PER_PAGE = 14

export type AppointmentRow = typeof appointments.$inferSelect
type LinkPurpose = 'confirm' | 'cancel' | 'ics'

// ── Settings ────────────────────────────────────────────────────────────────

export async function getAppointmentSettings(event: H3Event): Promise<AppointmentSettings> {
  return parseAppointmentSettings(await resolveSetting(event, APPOINTMENT_SETTINGS_KEY))
}

/** Checks an `appointments.settings` value sent to the settings PATCH. Throws a 422. */
export function normalizeAppointmentSetting(value: unknown): AppointmentSettings {
  if (!value || typeof value !== 'object') throw validationError('Appointments: these settings aren\'t valid')
  const raw = value as { hours?: Record<string, unknown>; daysOff?: unknown; blockedTimes?: unknown }
  const parsed = parseAppointmentSettings(value)
  for (const d of WEEKDAYS) {
    const sent = Array.isArray(raw.hours?.[d]) ? (raw.hours![d] as unknown[]).length : 0
    if (sent !== parsed.hours[d].length) throw validationError('Appointments: some hours aren\'t valid times (use HH:MM).')
  }
  const sentDays = Array.isArray(raw.daysOff) ? raw.daysOff.length : 0
  if (sentDays !== parsed.daysOff.length) throw validationError('Appointments: some days off aren\'t valid dates.')
  const sentBlocked = Array.isArray(raw.blockedTimes) ? raw.blockedTimes.length : 0
  if (sentBlocked !== parsed.blockedTimes.length) throw validationError('Appointments: blocked hours need a date and a start time earlier than the end time.')
  if (Number((value as { secondReminderHours?: unknown }).secondReminderHours) > 0 && !parsed.secondReminderHours) {
    throw validationError('Appointments: the second reminder must be closer to the start than the first.')
  }
  const sentReview = (value as { followUp?: { reviewUrl?: unknown } }).followUp?.reviewUrl
  if (typeof sentReview === 'string' && sentReview.trim() && !parsed.followUp.reviewUrl) {
    throw validationError('Appointments: the review link must be a web address starting with https://')
  }
  return parsed
}

/** The working hours on one date (site wall clock), with any blocked hours cut out. */
export function hoursFor(settings: AppointmentSettings, business: BusinessInfo | null, date: string): TimeRange[] {
  if (isDayOff(settings, date)) return []
  const base = settings.useOpeningHours ? (business ? slotsOn(business, date).slots : []) : settings.hours[weekdayOf(date)]
  const blocked = settings.blockedTimes.filter(b => b.date === date)
  return subtractBlockedTimes(base, blocked)
}

// ── Links ───────────────────────────────────────────────────────────────────

function linkSecret(): string {
  const secret = useRuntimeConfig().betterAuthSecret as string | undefined
  if (!secret) throw new Error('betterAuthSecret is not configured')
  return secret
}

export function appointmentToken(purpose: LinkPurpose, siteId: string, id: string): Promise<string> {
  return hmacSha256Hex(linkSecret(), `appointment:${purpose}:${siteId}:${id}`)
}

export async function verifyAppointmentToken(purpose: LinkPurpose, siteId: string, id: string, token: string): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(token)) return false
  return constantTimeEqualHex(await appointmentToken(purpose, siteId, id), token)
}

async function appointmentLink(event: H3Event, purpose: 'confirm' | 'cancel', siteId: string, id: string): Promise<string> {
  const params = new URLSearchParams({ do: purpose, id, token: await appointmentToken(purpose, siteId, id) })
  return `${bookingOrigin(event)}/appointment?${params}`
}

export async function appointmentIcsLink(event: H3Event, siteId: string, id: string): Promise<string> {
  return `${bookingOrigin(event)}/_nuxflow/appointment-ics/${id}?token=${await appointmentToken('ics', siteId, id)}`
}

/**
 * The staff feed lists clients' names, emails, phones and notes, so its link can be replaced:
 * the token includes a stored key (`STAFF_FEED_KEY`, empty until the first "Make a new
 * link", so links made before it existed keep working).
 */
const STAFF_FEED_KEY = 'appointments.staff_feed_key'

async function staffCalendarToken(event: H3Event, siteId: string): Promise<string> {
  const key = await resolveStringSetting(event, STAFF_FEED_KEY)
  return hmacSha256Hex(linkSecret(), key ? `appointments-staff-ics:${siteId}:${key}` : `appointments-staff-ics:${siteId}`)
}

export async function verifyStaffCalendarToken(event: H3Event, siteId: string, token: string): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(token)) return false
  return constantTimeEqualHex(await staffCalendarToken(event, siteId), token)
}

export async function staffCalendarLink(event: H3Event, siteId: string): Promise<string> {
  return `${bookingOrigin(event)}/_nuxflow/appointments.ics?token=${await staffCalendarToken(event, siteId)}`
}

/** "Make a new link": the old staff feed link stops working at once. */
export async function rotateStaffCalendarLink(event: H3Event, siteId: string): Promise<string> {
  await saveSetting(event, STAFF_FEED_KEY, randomToken(16))
  return staffCalendarLink(event, siteId)
}

// ── The service on a page ───────────────────────────────────────────────────

interface CanvasBlockLike { id?: string; type?: string; props?: Record<string, unknown>; children?: Record<string, unknown> }

/** An Appointment block by id, anywhere in a page's blocks (columns included). */
export function findAppointmentBlock(content: unknown, blockId: string): CanvasBlockLike | null {
  const walk = (list: unknown): CanvasBlockLike | null => {
    if (!Array.isArray(list)) return null
    for (const b of list as CanvasBlockLike[]) {
      if (!b || typeof b !== 'object') continue
      if (b.id === blockId && b.type === APPOINTMENT_BLOCK) return b
      for (const kids of Object.values(b.children ?? {})) {
        const found = walk(kids)
        if (found) return found
      }
    }
    return null
  }
  return walk((content as { blocks?: unknown } | null)?.blocks)
}

export interface ServiceContext {
  siteId: string
  page: { id: string; slug: string; title: string; sourceItemId: string | null }
  blockId: string
  service: AppointmentService
  timeZone: string
  locale: string
}

/**
 * The service an Appointment block offers on the published page at `path`, when the visitor
 * may see that page. 404 otherwise, so a gated page isn't confirmed.
 */
export async function resolveService(event: H3Event, path: string, blockId: string): Promise<ServiceContext> {
  const siteId = requireSiteId(event)
  const db = useDb(event)
  const slugPath = path.replace(/^\/+|\/+$/g, '') || 'home'
  const { locale, slug } = await parseLocalePath(db, siteId, slugPath)
  const page = await findPublishedPage(db, siteId, slug || 'home', locale)
  if (!page) throw notFound()
  const gate = await checkContentAccess(event, { id: page.id, sourceItemId: page.sourceItemId, visibility: page.visibility, settings: page.settings as Record<string, unknown> | null }, siteId)
  if (gate?.blocked) throw notFound()
  const block = findAppointmentBlock(page.content, blockId)
  if (!block) throw notFound()
  const site = await db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { timezone: true, locale: true } })
  return {
    siteId,
    page: { id: page.id, slug: page.slug, title: page.title, sourceItemId: page.sourceItemId },
    blockId,
    service: parseService(block.props, page.title),
    timeZone: site?.timezone || 'UTC',
    locale: page.locale || site?.locale || 'en',
  }
}

// ── The diary ───────────────────────────────────────────────────────────────

/** Rows that take up time: booked or waiting for approval, or kept for someone whose time isn't up. */
function isLive(now: string): SQL {
  return sql`(${appointments.status} in ('confirmed', 'requested') or (${appointments.status} in ('pending', 'held') and ${appointments.holdExpiresAt} > ${now}))`
}

async function busyBetween(db: Db, siteId: string, from: string, to: string, now: string): Promise<Busy[]> {
  const rows = await db.select({ start: appointments.startsAt, end: appointments.blockedUntil }).from(appointments).where(and(
    eq(appointments.siteId, siteId),
    lt(appointments.startsAt, to),
    gt(appointments.blockedUntil, from),
    isLive(now),
  ))
  return rows
}

/** What the block shows: the service and the free times for DAYS_PER_PAGE days from `from`. */
export async function listFreeTimes(event: H3Event, ctx: ServiceContext, from?: string): Promise<AppointmentFreeTimes> {
  const db = useDb(event)
  const now = new Date()
  const nowIso = now.toISOString()
  const today = todayIn(ctx.timeZone, now)
  const last = addDays(today, ctx.service.daysAhead)
  const first = from && /^\d{4}-\d{2}-\d{2}$/.test(from) && from > today ? (from > last ? last : from) : today
  const end = addDays(first, DAYS_PER_PAGE - 1) > last ? last : addDays(first, DAYS_PER_PAGE - 1)

  const [settings, business, calendar] = await Promise.all([getAppointmentSettings(event), getBusinessInfo(event), getBusyCalendar(event)])
  const windowStart = zonedToUtc(`${first}T00:00`, ctx.timeZone) ?? nowIso
  const windowEnd = zonedToUtc(`${addDays(end, 1)}T00:00`, ctx.timeZone) ?? nowIso
  const dbBusy = await busyBetween(db, ctx.siteId, windowStart, windowEnd, nowIso)
  const importedBusy = calendar.busy.filter(b => b.start < windowEnd && b.end > windowStart)
  const busy = importedBusy.length ? [...dbBusy, ...importedBusy] : dbBusy

  // Days that already have the most appointments the practitioner takes show no times.
  const perDay = settings.maxPerDay ? countByDate(dbBusy.map(b => b.start), iso => utcToZoned(iso, ctx.timeZone).slice(0, 10)) : null
  const days: Array<{ date: string; times: Array<{ start: string; time: string }> }> = []
  for (let d = first; d <= end; d = addDays(d, 1)) {
    if (perDay && (perDay.get(d) ?? 0) >= settings.maxPerDay) {
      days.push({ date: d, times: [] })
      continue
    }
    const times = freeTimes({ date: d, hours: hoursFor(settings, business, d), service: ctx.service, busy, now, toUtc: w => zonedToUtc(w, ctx.timeZone) })
    days.push({ date: d, times: times.map(t => ({ start: t.start, time: t.time })) })
  }
  const service: PublicService = {
    name: ctx.service.name,
    duration: ctx.service.duration,
    durationText: formatDuration(ctx.service.duration),
    price: ctx.service.price,
    currency: ctx.service.currency,
    cancelHours: ctx.service.cancelHours,
    canPayByCard: ctx.service.price ? await bookingPaymentsReady(event) : false,
    location: ctx.service.location,
    visitorTime: ctx.service.visitorTime,
    approval: ctx.service.approval,
  }
  return {
    service,
    timeZone: ctx.timeZone,
    days,
    previous: first > today ? (addDays(first, -DAYS_PER_PAGE) < today ? today : addDays(first, -DAYS_PER_PAGE)) : null,
    next: end < last ? addDays(end, 1) : null,
  }
}

function whenText(row: Pick<AppointmentRow, 'startsAt' | 'endsAt'>, timeZone: string, locale: string): string {
  return formatEventWhen({ eventStartAt: row.startsAt, eventEndAt: row.endsAt, eventAllDay: false }, timeZone, locale)
}

/** Takes the slot for a draft row (or a pending/held one whose time may have run out). */
/** The site's daily cap for the day an appointment starts on: its UTC bounds and the limit. */
interface DayCap { from: string; to: string; max: number }

function dayCapFor(settings: AppointmentSettings, startIso: string, timeZone: string): DayCap | null {
  if (!settings.maxPerDay) return null
  const date = utcToZoned(startIso, timeZone).slice(0, 10)
  const from = zonedToUtc(`${date}T00:00`, timeZone)
  const to = zonedToUtc(`${addDays(date, 1)}T00:00`, timeZone)
  return from && to ? { from, to, max: settings.maxPerDay } : null
}

/** dayCapFor() for an existing row, when the settings and time zone aren't to hand. */
async function siteDayCap(event: H3Event, row: Pick<AppointmentRow, 'siteId' | 'startsAt'>): Promise<DayCap | null> {
  const [settings, site] = await Promise.all([
    getAppointmentSettings(event),
    useDb(event).query.sites.findFirst({ where: eq(sites.id, row.siteId), columns: { timezone: true } }),
  ])
  return dayCapFor(settings, row.startsAt, site?.timezone || 'UTC')
}

/**
 * Makes a row live, in one conditional UPDATE: refused if anything live overlaps it or, with
 * a `cap`, if that day already has `cap.max` live appointments. The team's own bookings pass
 * no cap: the limit is for online bookings.
 */
async function claim(db: Db, siteId: string, id: string, from: AppointmentRow['status'][], to: 'pending' | 'held' | 'requested' | 'confirmed', holdMs: number | null, cap: DayCap | null = null): Promise<boolean> {
  const nowDate = new Date()
  const now = nowDate.toISOString()
  const dayFull = cap
    ? sql`(
        select count(*) from appointments same_day
        where same_day.site_id = ${siteId}
          and same_day.id <> appointments.id
          and same_day.starts_at >= ${cap.from}
          and same_day.starts_at < ${cap.to}
          and (same_day.status in ('confirmed', 'requested') or (same_day.status in ('pending', 'held') and same_day.hold_expires_at > ${now}))
      ) >= ${cap.max}`
    : null
  const other = sql`exists (
    select 1 from appointments taken
    where taken.site_id = ${siteId}
      and taken.id <> appointments.id
      and taken.starts_at < appointments.blocked_until
      and taken.blocked_until > appointments.starts_at
      and (taken.status in ('confirmed', 'requested') or (taken.status in ('pending', 'held') and taken.hold_expires_at > ${now}))
  )`
  const [row] = await db.update(appointments)
    .set({
      status: to,
      holdExpiresAt: holdMs ? new Date(nowDate.getTime() + holdMs).toISOString() : null,
      ...(to === 'confirmed' ? { confirmedAt: now } : {}),
      updatedAt: now,
    })
    .where(and(eq(appointments.id, id), eq(appointments.siteId, siteId), inArray(appointments.status, from), sql`not ${other}`, dayFull ? sql`not ${dayFull}` : undefined))
    .returning({ id: appointments.id })
  return Boolean(row)
}

async function canEmail(event: H3Event): Promise<boolean> {
  const { emailProvider } = await loadEmailConfig(event)
  return Boolean(emailProvider) && emailProvider !== 'console'
}

function notifyTeam(event: H3Event, title: string, body: string, type: 'appointment.booked' | 'appointment.requested' = 'appointment.booked'): void {
  waitUntil(event, notifySiteRole(event, {
    siteId: requireSiteId(event),
    minRole: 'editor',
    type,
    title,
    body,
    pushUrl: '/admin/appointments',
    ...(type === 'appointment.requested' ? { actionLabel: 'Approve or decline' } : {}),
  }).catch((err) => {
    console.error('[appointments] Team notification failed:', err)
  }))
}

/**
 * Tells plugins and webhooks an appointment was booked or given up: every path that confirms
 * one sends `booking.created`, and cancelling a confirmed one sends `booking.cancelled`.
 */
function announceAppointment(event: H3Event, row: Pick<AppointmentRow, 'id' | 'siteId' | 'serviceName' | 'startsAt' | 'endsAt' | 'name' | 'email'>, hook: 'booking.created' | 'booking.cancelled'): void {
  if (hook === 'booking.created') releaseHeldIntake(event, 'appointment', row.siteId, row.id)
  queuePluginHook(event, row.siteId, hook, {
    kind: 'appointment',
    appointmentId: row.id,
    service: row.serviceName,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    name: row.name,
    email: row.email,
  })
}

/** What a confirmed address or payment makes a row: a request when the business approves bookings. */
function liveStatus(row: Pick<AppointmentRow, 'needsApproval'>): 'requested' | 'confirmed' {
  return row.needsApproval ? 'requested' : 'confirmed'
}

/** A new request: the visitor is told it's with the business, the team is asked to answer it. */
async function announceRequest(event: H3Event, row: AppointmentRow, place?: EmailPlace): Promise<void> {
  const where = place ?? await placeFor(event, row)
  if (row.email) await sendAppointmentEmail(event, row, 'requested', where).catch(err => console.error('[appointments] Request email failed:', err))
  const paid = row.paymentStatus === 'paid' ? ' They have paid; declining refunds them.' : ''
  notifyTeam(event, `Appointment request: ${row.serviceName}`, `${row.name} asked for ${whenText(row, where.timeZone, where.locale)}. Approve or decline it in Appointments.${paid}`, 'appointment.requested')
}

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
    notifyTeam(event, `New appointment: ${service.name}`, `${name}, ${when}.`)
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

async function cancelRow(db: Db, siteId: string, id: string): Promise<void> {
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
    expiresInMinutes: CHECKOUT_MINUTES,
  }))
  await useDb(event).update(appointments)
    .set({ stripeSessionId: session.id, updatedAt: new Date().toISOString() })
    .where(and(eq(appointments.id, row.id), eq(appointments.siteId, ctx.siteId)))
  if (!session.url) throw new Error('Stripe returned no checkout address')
  return session.url
}

// ── Emails ──────────────────────────────────────────────────────────────────

type AppointmentEmail = 'confirm' | 'requested' | 'booked' | 'declined' | 'request_expired' | 'cancelled' | 'cancelled_by_you' | 'reminder' | 'no_slot_refunded' | 'follow_up'

interface EmailPlace {
  timeZone: string
  locale: string
  slug: string
  /** From the service's block as it is now, so a changed address reaches later emails. */
  location: string
  joinLink: string | null
}

export async function placeFor(event: H3Event, row: Pick<AppointmentRow, 'siteId' | 'contentItemId' | 'blockId'>): Promise<EmailPlace> {
  const db = useDb(event)
  const [site, item] = await Promise.all([
    db.query.sites.findFirst({ where: eq(sites.id, row.siteId), columns: { timezone: true, locale: true } }),
    db.query.contentItems.findFirst({ where: and(eq(contentItems.id, row.contentItemId), eq(contentItems.siteId, row.siteId)), columns: { slug: true, locale: true, content: true } }),
  ])
  const block = item ? findAppointmentBlock(item.content, row.blockId) : null
  const service = block ? parseService(block.props) : null
  return {
    timeZone: site?.timezone || 'UTC',
    locale: item?.locale || site?.locale || 'en',
    slug: item?.slug ?? '',
    location: service?.location ?? '',
    joinLink: service?.joinLink ?? null,
  }
}

async function sendAppointmentEmail(event: H3Event, row: AppointmentRow, kind: AppointmentEmail, place?: EmailPlace, refunded = false, followUp?: AppointmentFollowUp, message = ''): Promise<void> {
  const where = place ?? await placeFor(event, row)
  const siteId = row.siteId
  // An online service booked from another time zone: their own time too, so nobody does sums.
  const theirs = row.visitorTimeZone && row.visitorTimeZone !== where.timeZone ? whenText(row, row.visitorTimeZone, where.locale) : ''
  const when = `${whenText(row, where.timeZone, where.locale)}${theirs ? ` (${theirs} your time)` : ''}`
  const origin = bookingOrigin(event)
  const pageUrl = where.slug ? `${origin}${publicPathForItem({ slug: where.slug }, where.locale)}` : origin
  const view = { label: 'View the details', url: pageUrl }
  const booked = kind === 'booked' || kind === 'reminder'
  const cancelUrl = booked || kind === 'requested' ? await appointmentLink(event, 'cancel', siteId, row.id) : ''
  const icsUrl = booked ? await appointmentIcsLink(event, siteId, row.id) : ''
  const policy = row.paymentStatus === 'paid'
    ? row.cancelHours ? ` Cancel at least ${row.cancelHours % 24 === 0 ? `${row.cancelHours / 24} ${row.cancelHours === 24 ? 'day' : 'days'}` : `${row.cancelHours} hours`} before for a refund.` : ' Cancel any time before it starts for a refund.'
    : ''
  const refundLine = refunded ? ' Your payment has been refunded; it can take a few days to reach your account.' : ''
  const paidLine = row.paymentStatus === 'paid' ? ' If we can\'t do it, your payment will be refunded in full.' : ''

  const emails: Record<AppointmentEmail, { subject: string; heading: string; body: string; action: { label: string; url: string }; footnote?: string }> = {
    confirm: {
      subject: `Confirm your appointment: ${row.serviceName}`,
      heading: 'Please confirm your appointment',
      body: `Someone (hopefully you) asked to book ${row.serviceName}. One more click and it's done. We're keeping the time for you for the next 15 minutes.`,
      action: { label: 'Yes, confirm my appointment', url: await appointmentLink(event, 'confirm', siteId, row.id) },
      footnote: 'If you didn\'t ask for this, ignore this email and nothing will happen.',
    },
    requested: {
      subject: `Request received: ${row.serviceName}`,
      heading: 'We\'ve got your request',
      body: `Thank you for asking to book ${row.serviceName}. We'll check it and email you as soon as it's confirmed. The time is kept for you meanwhile.${paidLine}`,
      action: view,
      footnote: `Changed your mind? Withdraw your request here: ${cancelUrl}`,
    },
    declined: {
      subject: `Not available: ${row.serviceName}`,
      heading: 'Sorry, we can\'t do that time',
      body: `We're sorry, we can't accept your request for ${row.serviceName}.${refundLine} Please choose another time, or get in touch.`,
      action: { label: 'Choose another time', url: pageUrl },
    },
    request_expired: {
      subject: `Not confirmed: ${row.serviceName}`,
      heading: 'We couldn\'t confirm your request',
      body: `We're sorry, your request for ${row.serviceName} wasn't confirmed in time, so it has been cancelled.${refundLine} Please choose another time, or get in touch.`,
      action: { label: 'Choose another time', url: pageUrl },
    },
    booked: {
      subject: `Booked: ${row.serviceName}`,
      heading: 'You\'re booked',
      body: `Your appointment for ${row.serviceName} is booked.`,
      action: { label: 'Add to my calendar', url: icsUrl },
      footnote: `Can't make it? Cancel here:${policy} ${cancelUrl}`,
    },
    reminder: {
      subject: `Reminder: ${row.serviceName}`,
      heading: 'See you soon',
      body: `This is a reminder of your appointment for ${row.serviceName}.`,
      action: { label: 'Add to my calendar', url: icsUrl },
      footnote: `Can't make it? Cancel here:${policy} ${cancelUrl}`,
    },
    cancelled: {
      subject: `Cancelled: ${row.serviceName}`,
      heading: 'Your appointment was cancelled',
      body: `We're sorry, your appointment for ${row.serviceName} has been cancelled.${refundLine} Please get in touch if you'd like to book another time.`,
      action: view,
    },
    cancelled_by_you: {
      subject: row.status === 'requested' ? `Request withdrawn: ${row.serviceName}` : `Cancelled: ${row.serviceName}`,
      heading: row.status === 'requested' ? 'Your request is withdrawn' : 'Your appointment is cancelled',
      body: row.status === 'requested'
        ? `As you asked, your request for ${row.serviceName} has been withdrawn.${refundLine}`
        : `As you asked, your appointment for ${row.serviceName} has been cancelled.${refundLine}`,
      action: view,
    },
    follow_up: {
      subject: `Thank you: ${row.serviceName}`,
      heading: 'Thanks for coming',
      body: followUp?.message || `Thank you for your appointment for ${row.serviceName}. We hope it went well.`,
      action: followUp?.reviewUrl ? { label: 'Leave a review', url: followUp.reviewUrl } : { label: 'Book again', url: pageUrl },
      footnote: followUp?.reviewUrl ? `Would you like to come again? Book here: ${pageUrl}` : undefined,
    },
    no_slot_refunded: {
      subject: `We've refunded you: ${row.serviceName}`,
      heading: 'We couldn\'t keep that time',
      body: `We received your payment for ${row.serviceName}, but the time was no longer free, so we've refunded you in full. It can take a few days to reach your account. Please book another time.`,
      action: view,
    },
  }
  const email = emails[kind]
  await sendTemplatedEmail(event, {
    to: row.email,
    subject: email.subject,
    category: 'appointment',
    template: {
      preheader: kind === 'follow_up' ? email.heading : when,
      heading: email.heading,
      // A thank-you is about what's done: no time or place to repeat.
      paragraphs: kind === 'follow_up' ? email.body.split(/\n{2,}/).map(p => p.trim()).filter(Boolean) : [
        email.body,
        // The business's own words when declining, kept apart from ours.
        ...(message ? [`Their message: ${message}`] : []),
        when,
        ...(where.location && kind !== 'no_slot_refunded' ? [`Where: ${where.location}`] : []),
        // Only once the time is theirs: a link sent with the confirm email could be passed on.
        ...(where.joinLink && booked ? [`Join online: ${where.joinLink}`] : []),
      ],
      action: email.action,
      footnote: email.footnote,
    },
  })
}

// ── Links from emails ───────────────────────────────────────────────────────

async function rowFromLink(event: H3Event, purpose: LinkPurpose, id: string, token: string): Promise<AppointmentRow | null> {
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
export async function describeAppointmentLink(event: H3Event, purpose: 'confirm' | 'cancel', id: string, token: string) {
  const row = await rowFromLink(event, purpose, id, token)
  if (!row) return null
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
  notifyTeam(event, `New appointment: ${row.serviceName}`, `${row.name}, ${whenText(row, place.timeZone, place.locale)}.`)
  announceAppointment(event, fresh, 'booking.created')
  return result(event, fresh, 'confirmed')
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
  notifyTeam(event, row.status === 'requested' ? `Appointment request withdrawn: ${row.serviceName}` : `Appointment cancelled: ${row.serviceName}`, `${row.name} ${row.status === 'requested' ? 'withdrew their request for' : 'cancelled'} ${whenText(row, place.timeZone, place.locale)}.`)
  return result(event, { ...row, status: 'cancelled' }, 'cancelled', { refund: refunded })
}

/** Refund (when asked and paid) first, so a refused refund leaves the booking as it was. */
async function cancelWithRefund(event: H3Event, row: AppointmentRow, refund: boolean, reason: string): Promise<boolean> {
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
      or(inArray(appointments.status, ['confirmed', 'cancelled']), isLive(now)),
    ),
    orderBy: scope === 'upcoming' ? [asc(appointments.startsAt)] : [desc(appointments.startsAt)],
    limit: 300,
  })
  const [site, calendar, calendarFeedUrl] = await Promise.all([
    db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { timezone: true, locale: true } }),
    getBusyCalendar(event),
    staffCalendarLink(event, siteId),
  ])
  const timeZone = site?.timezone || 'UTC'
  return {
    timeZone,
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
  notifyTeam(event, `Appointment request expired: ${row.serviceName}`, `${row.name}'s request for ${whenText(row, place.timeZone, place.locale)} wasn't answered before it started, so it was cancelled${refunded ? ' and refunded' : ''}.${unrefunded}`, 'appointment.requested')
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
    notifyTeam(event, `New appointment: ${row.serviceName}`, `${row.name} paid for ${whenText(row, place.timeZone, place.locale)}.`)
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

// ── My bookings, reminders ──────────────────────────────────────────────────

/** Someone's upcoming appointments, for /booking/my. */
export async function listAppointmentsFor(event: H3Event, email: string) {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const now = new Date().toISOString()
  const rows = await db.query.appointments.findMany({
    where: and(eq(appointments.siteId, siteId), eq(appointments.email, normalizeEmail(email)), gte(appointments.endsAt, now), or(eq(appointments.status, 'confirmed'), isLive(now))),
    orderBy: [asc(appointments.startsAt)],
    limit: 50,
  })
  const site = await db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { timezone: true, locale: true } })
  return Promise.all(rows.map(async r => ({
    id: r.id,
    service: r.serviceName,
    when: whenText(r, site?.timezone || 'UTC', site?.locale || 'en'),
    status: r.status,
    cancelUrl: await appointmentLink(event, 'cancel', siteId, r.id),
    // Free bookings wait for the emailed link; this list was opened from a signed link to
    // the same address, so it can offer the same confirm button.
    confirmUrl: r.status === 'pending' ? await appointmentLink(event, 'confirm', siteId, r.id) : null,
  })))
}

/** Hourly: one reminder. The row is claimed before the email, so two runs can't send it twice. */
export async function sendAppointmentReminder(event: H3Event, row: AppointmentRow, kind: ReminderKind = 'first'): Promise<boolean> {
  if (!row.email) return false
  const db = useDb(event)
  const column = kind === 'first' ? appointments.reminderSentAt : appointments.secondReminderSentAt
  const [claimed] = await db.update(appointments)
    .set(kind === 'first' ? { reminderSentAt: new Date().toISOString() } : { secondReminderSentAt: new Date().toISOString() })
    .where(and(eq(appointments.id, row.id), eq(appointments.siteId, row.siteId), eq(appointments.status, 'confirmed'), sql`${column} is null`))
    .returning({ id: appointments.id })
  if (!claimed) return false
  await sendAppointmentEmail(event, row, 'reminder')
  return true
}

/** Hourly: the thank-you after an appointment. Claimed before the email. */
export async function sendAppointmentFollowUp(event: H3Event, row: AppointmentRow): Promise<boolean> {
  if (!row.email) return false
  const db = useDb(event)
  // Read now, not from the sweep: the owner may have switched it off since.
  const settings = parseAppointmentSettings(await resolveSetting(event, 'appointments.settings'))
  if (!settings.followUp.enabled) return false
  const [claimed] = await db.update(appointments)
    .set({ followUpSentAt: new Date().toISOString() })
    .where(and(eq(appointments.id, row.id), eq(appointments.siteId, row.siteId), eq(appointments.status, 'confirmed'), sql`${appointments.followUpSentAt} is null`))
    .returning({ id: appointments.id })
  if (!claimed) return false
  await sendAppointmentEmail(event, row, 'follow_up', undefined, false, settings.followUp)
  return true
}

/** How far back a follow-up is still sent: switching it on doesn't thank last month's visitors. */
const FOLLOW_UP_WINDOW_HOURS = 48

/**
 * Confirmed appointments that ended at least the site's follow-up hours ago (but not more than
 * two days past that) with no thank-you yet, on every open site that has the follow-up on.
 */
export async function dueFollowUps(db: Db, limit = 200): Promise<AppointmentRow[]> {
  const now = new Date()
  const closed = db.select({ id: sites.id }).from(sites).where(or(eq(sites.status, 'suspended'), sql`${sites.moveState} is not null`))
  const setting = (path: string) => sql`(select json_extract(ss.value, ${path}) from site_settings ss where ss.site_id = ${appointments.siteId} and ss.key = 'appointments.settings')`
  const hoursAfter = sql`coalesce(${setting('$.followUp.hoursAfter')}, 2)`
  const endedHoursAgo = sql`((julianday(${now.toISOString()}) - julianday(${appointments.endsAt})) * 24)`
  return db.query.appointments.findMany({
    where: and(
      eq(appointments.status, 'confirmed'),
      ne(appointments.email, ''),
      sql`${appointments.followUpSentAt} is null`,
      lt(appointments.endsAt, now.toISOString()),
      gte(appointments.endsAt, new Date(now.getTime() - (FOLLOW_UP_MAX_HOURS + FOLLOW_UP_WINDOW_HOURS) * 3_600_000).toISOString()),
      sql`${setting('$.followUp.enabled')} = 1`,
      sql`${endedHoursAgo} >= ${hoursAfter} and ${endedHoursAgo} < ${hoursAfter} + ${FOLLOW_UP_WINDOW_HOURS}`,
      notInArray(appointments.siteId, closed),
    ),
    orderBy: [asc(appointments.endsAt)],
    limit,
  })
}

/**
 * Confirmed appointments whose first or second reminder is due, across every open site. The
 * timing is the site's (Settings → Appointments), read from its stored settings in the query.
 */
export async function dueReminders(db: Db, limit = 200): Promise<{ row: AppointmentRow, kind: ReminderKind }[]> {
  const now = new Date()
  const closed = db.select({ id: sites.id }).from(sites).where(or(eq(sites.status, 'suspended'), sql`${sites.moveState} is not null`))
  const setting = (field: string) => sql`(select json_extract(ss.value, ${`$.${field}`}) from site_settings ss where ss.site_id = ${appointments.siteId} and ss.key = 'appointments.settings')`
  const find = (kind: ReminderKind) => db.query.appointments.findMany({
    where: and(
      eq(appointments.status, 'confirmed'),
      ne(appointments.email, ''),
      sql`${kind === 'first' ? appointments.reminderSentAt : appointments.secondReminderSentAt} is null`,
      gte(appointments.startsAt, now.toISOString()),
      lt(appointments.startsAt, reminderWindowEnd(now)),
      reminderDueSql({
        kind,
        startsAt: appointments.startsAt,
        bookedAt: sql`coalesce(${appointments.confirmedAt}, ${appointments.createdAt})`,
        first: setting('reminderHours'),
        second: setting('secondReminderHours'),
        now,
      }),
      notInArray(appointments.siteId, closed),
    ),
    orderBy: [asc(appointments.startsAt)],
    limit,
  })
  const [first, second] = await Promise.all([find('first'), find('second')])
  return [...first.map(row => ({ row, kind: 'first' as const })), ...second.map(row => ({ row, kind: 'second' as const }))]
}
