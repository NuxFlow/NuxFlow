import type { H3Event } from 'h3'
import type { appointments } from '@nuxflow/db/schema'
import { slotsOn, type BusinessInfo } from '@nuxflow/canvas/business'
import { resolveSetting, resolveStringSetting, saveSetting } from '../settings'
import { randomToken } from '../../../shared/lib/base64'
import { signLink, verifyLink } from '../signed-links'
import { bookingOrigin } from '../class-passes'
import { validationError } from '../response'
import { WEEKDAYS, isDayOff, parseAppointmentSettings, subtractBlockedTimes, weekdayOf, type AppointmentSettings, type TimeRange } from '../../../shared/lib/appointments'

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
 *
 * One file per part, with no barrel: Nitro auto-imports every export in `server/utils/**`,
 * so import from the part itself.
 * - `shared.ts`: setting keys, hold times, settings, opening hours, signed links
 * - `service.ts`: finding the service (the block) on the published page
 * - `diary.ts`: free times, taking a slot, the daily cap, team notices and hooks
 * - `booking.ts`: a visitor booking
 * - `emails.ts`: the booking emails and where the appointment takes place
 * - `links.ts`: the emailed confirm and cancel links, cancel terms and refunds
 * - `team.ts`: the team's list, bookings, approve/decline/cancel/erase, expiring requests
 * - `payments.ts`: Stripe settling, expired checkouts, refunds made in Stripe
 * - `reminders.ts`: reminders, thank-you emails, someone's own appointments
 */

export const APPOINTMENT_SETTINGS_KEY = 'appointments.settings'
export const APPOINTMENT_BLOCK = 'canvas-appointment'

/**
 * How long a free booking keeps its slot while waiting for the emailed link. Short, because
 * anyone can type any address: a longer hold let a bot keep a diary looking full.
 */
export const CONFIRM_HOLD_MS = 15 * 60_000
/** How long a visitor has at Stripe (its minimum is 30 minutes). */
export const APPOINTMENT_CHECKOUT_MINUTES = 31
export const CHECKOUT_HOLD_MS = (APPOINTMENT_CHECKOUT_MINUTES + 5) * 60_000
/** Days of free times the block gets per request. */
export const DAYS_PER_PAGE = 14

export type AppointmentRow = typeof appointments.$inferSelect
export type AppointmentLinkPurpose = 'confirm' | 'cancel' | 'ics' | 'stop-follow-up'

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

export function appointmentToken(purpose: AppointmentLinkPurpose, siteId: string, id: string): Promise<string> {
  return signLink('appointment', purpose, siteId, id)
}

export async function verifyAppointmentToken(purpose: AppointmentLinkPurpose, siteId: string, id: string, token: string): Promise<boolean> {
  return verifyLink(token, 'appointment', purpose, siteId, id)
}

export async function appointmentLink(event: H3Event, purpose: 'confirm' | 'cancel' | 'stop-follow-up', siteId: string, id: string): Promise<string> {
  const params = new URLSearchParams({ do: purpose, id, token: await appointmentToken(purpose, siteId, id) })
  return `${bookingOrigin(event)}/appointment?${params}`
}

/** The address a mail app's own Unsubscribe button posts to (RFC 8058). */
export async function followUpUnsubscribeLink(event: H3Event, siteId: string, id: string): Promise<string> {
  const params = new URLSearchParams({ do: 'stop-follow-up', id, token: await appointmentToken('stop-follow-up', siteId, id) })
  return `${bookingOrigin(event)}/_nuxflow/appointments?${params}`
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

async function staffCalendarParts(event: H3Event, siteId: string): Promise<string[]> {
  const key = await resolveStringSetting(event, STAFF_FEED_KEY)
  return key ? ['appointments-staff-ics', siteId, key] : ['appointments-staff-ics', siteId]
}

async function staffCalendarToken(event: H3Event, siteId: string): Promise<string> {
  return signLink(...await staffCalendarParts(event, siteId))
}

export async function verifyStaffCalendarToken(event: H3Event, siteId: string, token: string): Promise<boolean> {
  return verifyLink(token, ...await staffCalendarParts(event, siteId))
}

export async function staffCalendarLink(event: H3Event, siteId: string): Promise<string> {
  return `${bookingOrigin(event)}/_nuxflow/appointments.ics?token=${await staffCalendarToken(event, siteId)}`
}

/** "Make a new link": the old staff feed link stops working at once. */
export async function rotateStaffCalendarLink(event: H3Event, siteId: string): Promise<string> {
  await saveSetting(event, STAFF_FEED_KEY, randomToken(16))
  return staffCalendarLink(event, siteId)
}
