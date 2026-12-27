import type { H3Event } from 'h3'
import { and, asc, eq, gte, isNotNull, lt, ne, not, notInArray, or, sql, type SQLWrapper } from 'drizzle-orm'
import { appointments, sites } from '@nuxflow/db/schema'
import { reminderDueSql, reminderWindowEnd, type ReminderKind } from '../booking-reminder-sql'
import { useDb, type Db } from '../db'
import { resolveSetting } from '../settings'
import { normalizeEmail } from '../mailing-list'
import { requireSiteId } from '../site-context'
import { FOLLOW_UP_MAX_HOURS, parseAppointmentSettings } from '../../../shared/lib/appointments'
import { isLiveAppointment, whenText } from './diary'
import { sendAppointmentEmail } from './emails'
import { appointmentLink, type AppointmentRow } from './shared'

// ── My bookings, reminders ──────────────────────────────────────────────────

/** Someone's upcoming appointments, for /booking/my. */
export async function listAppointmentsFor(event: H3Event, email: string) {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const now = new Date().toISOString()
  const rows = await db.query.appointments.findMany({
    where: and(eq(appointments.siteId, siteId), eq(appointments.email, normalizeEmail(email)), gte(appointments.endsAt, now), or(eq(appointments.status, 'confirmed'), isLiveAppointment(now))),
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

/**
 * Has this person said no to thank-you emails, on any of their bookings with the site? One
 * column on the row they said it on, so there's nothing else to keep about them.
 */
function stoppedFollowUps(siteId: SQLWrapper | string, email: SQLWrapper | string) {
  return sql`exists (select 1 from appointments stopped where stopped.site_id = ${siteId} and stopped.email = ${email} and stopped.follow_up_opt_out_at is not null)`
}

export async function hasStoppedFollowUps(db: Db, row: Pick<AppointmentRow, 'siteId' | 'email'>): Promise<boolean> {
  const found = await db.query.appointments.findFirst({
    where: and(eq(appointments.siteId, row.siteId), eq(appointments.email, row.email), isNotNull(appointments.followUpOptOutAt)),
    columns: { id: true },
  })
  return Boolean(found)
}

/** Hourly: the thank-you after an appointment. Claimed before the email. */
export async function sendAppointmentFollowUp(event: H3Event, row: AppointmentRow): Promise<boolean> {
  if (!row.email) return false
  const db = useDb(event)
  // Read now, not from the sweep: the owner may have switched it off since.
  const settings = parseAppointmentSettings(await resolveSetting(event, 'appointments.settings'))
  if (!settings.followUp.enabled) return false
  // Asked again here: they may have stopped them since the sweep, or in this same run.
  if (await hasStoppedFollowUps(db, row)) return false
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
      not(stoppedFollowUps(appointments.siteId, appointments.email)),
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
