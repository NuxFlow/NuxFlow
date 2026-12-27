import type { H3Event } from 'h3'
import { and, eq, gt, inArray, lt, sql, type SQL } from 'drizzle-orm'
import { appointments, sites } from '@nuxflow/db/schema'
import { releaseHeldIntake } from '../booking-intake'
import { addDays, formatEventWhen, todayIn, utcToZoned, zonedToUtc } from '@nuxflow/canvas/events'
import { useDb, type Db } from '../db'
import { getBusyCalendar } from '../appointment-busy-calendar'
import { getBusinessInfo } from '../business'
import { loadEmailConfig } from '../email'
import { notifySiteRole } from '../notify'
import { requireSiteId } from '../site-context'
import { waitUntil } from '../cf-env'
import { queuePluginHook } from '../plugin-hooks'
import { bookingPaymentsReady } from '../class-passes'
import { countByDate, formatDuration, freeTimes, type AppointmentSettings, type Busy } from '../../../shared/lib/appointments'
import type { AppointmentFreeTimes, PublicService } from '../../../shared/lib/booking-types'
import { type EmailPlace, placeFor, sendAppointmentEmail } from './emails'
import type { ServiceContext } from './service'
import { type AppointmentRow, DAYS_PER_PAGE, getAppointmentSettings, hoursFor } from './shared'

// ── The diary ───────────────────────────────────────────────────────────────

/** Rows that take up time: booked or waiting for approval, or kept for someone whose time isn't up. */
export function isLiveAppointment(now: string): SQL {
  return sql`(${appointments.status} in ('confirmed', 'requested') or (${appointments.status} in ('pending', 'held') and ${appointments.holdExpiresAt} > ${now}))`
}

async function busyBetween(db: Db, siteId: string, from: string, to: string, now: string): Promise<Busy[]> {
  const rows = await db.select({ start: appointments.startsAt, end: appointments.blockedUntil }).from(appointments).where(and(
    eq(appointments.siteId, siteId),
    lt(appointments.startsAt, to),
    gt(appointments.blockedUntil, from),
    isLiveAppointment(now),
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
    followUp: settings.followUp.enabled,
    previous: first > today ? (addDays(first, -DAYS_PER_PAGE) < today ? today : addDays(first, -DAYS_PER_PAGE)) : null,
    next: end < last ? addDays(end, 1) : null,
  }
}

export function whenText(row: Pick<AppointmentRow, 'startsAt' | 'endsAt'>, timeZone: string, locale: string): string {
  return formatEventWhen({ eventStartAt: row.startsAt, eventEndAt: row.endsAt, eventAllDay: false }, timeZone, locale)
}

/** Takes the slot for a draft row (or a pending/held one whose time may have run out). */
/** The site's daily cap for the day an appointment starts on: its UTC bounds and the limit. */
interface DayCap { from: string; to: string; max: number }

export function dayCapFor(settings: AppointmentSettings, startIso: string, timeZone: string): DayCap | null {
  if (!settings.maxPerDay) return null
  const date = utcToZoned(startIso, timeZone).slice(0, 10)
  const from = zonedToUtc(`${date}T00:00`, timeZone)
  const to = zonedToUtc(`${addDays(date, 1)}T00:00`, timeZone)
  return from && to ? { from, to, max: settings.maxPerDay } : null
}

/** dayCapFor() for an existing row, when the settings and time zone aren't to hand. */
export async function siteDayCap(event: H3Event, row: Pick<AppointmentRow, 'siteId' | 'startsAt'>): Promise<DayCap | null> {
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
export async function claim(db: Db, siteId: string, id: string, from: AppointmentRow['status'][], to: 'pending' | 'held' | 'requested' | 'confirmed', holdMs: number | null, cap: DayCap | null = null): Promise<boolean> {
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

export async function canEmail(event: H3Event): Promise<boolean> {
  const { emailProvider } = await loadEmailConfig(event)
  return Boolean(emailProvider) && emailProvider !== 'console'
}

export function notifyAppointmentTeam(event: H3Event, title: string, body: string, type: 'appointment.booked' | 'appointment.requested' = 'appointment.booked'): void {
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
export function announceAppointment(event: H3Event, row: Pick<AppointmentRow, 'id' | 'siteId' | 'serviceName' | 'startsAt' | 'endsAt' | 'name' | 'email'>, hook: 'booking.created' | 'booking.cancelled'): void {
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
export function liveStatus(row: Pick<AppointmentRow, 'needsApproval'>): 'requested' | 'confirmed' {
  return row.needsApproval ? 'requested' : 'confirmed'
}

/** A new request: the visitor is told it's with the business, the team is asked to answer it. */
export async function announceRequest(event: H3Event, row: AppointmentRow, place?: EmailPlace): Promise<void> {
  const where = place ?? await placeFor(event, row)
  if (row.email) await sendAppointmentEmail(event, row, 'requested', where).catch(err => console.error('[appointments] Request email failed:', err))
  const paid = row.paymentStatus === 'paid' ? ' They have paid; declining refunds them.' : ''
  notifyAppointmentTeam(event, `Appointment request: ${row.serviceName}`, `${row.name} asked for ${whenText(row, where.timeZone, where.locale)}. Approve or decline it in Appointments.${paid}`, 'appointment.requested')
}
