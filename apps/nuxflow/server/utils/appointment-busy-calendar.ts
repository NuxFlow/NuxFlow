import type { H3Event } from 'h3'
import { zonedToUtc } from '@nuxflow/canvas/events'
import { fetchIcal, normalizeFeedUrl } from './availability'
import { resolveSetting, saveSetting } from './settings'
import { getSiteInfo } from './site-info'
import { requireSiteId } from './site-context'
import { httpError, validationError } from './response'
import { parseIcalBusyTimes, type BusyInterval } from '../../shared/lib/ical-busy'

/**
 * The practitioner's own calendar (Google, iCloud, Outlook…), linked in Admin → Appointments
 * by its private iCal address, so the times they're busy can't be booked.
 *
 * Kept in its own server-managed setting, apart from `appointments.settings` (the hours):
 * saving the hours sends that whole value, and used to drop the link with it. Synced by the
 * Sync button and every hour (`appointment-busy-sync`); a failed sync keeps the busy times it
 * had and records the error for the admin page.
 */

export const BUSY_CALENDAR_KEY = 'appointments.busy_calendar'

/** How far ahead busy times are kept. Appointments can be booked up to 365 days ahead. */
const DAYS_AHEAD = 366
/** Most busy intervals kept (merged, soonest first). */
const MAX_BUSY = 1000

export interface BusyCalendar {
  url: string | null
  syncedAt: string | null
  error: string | null
  busy: BusyInterval[]
}

const EMPTY: BusyCalendar = { url: null, syncedAt: null, error: null, busy: [] }

export function parseBusyCalendar(value: unknown): BusyCalendar {
  if (!value || typeof value !== 'object') return { ...EMPTY }
  const v = value as Record<string, unknown>
  const text = (x: unknown, max: number) => (typeof x === 'string' && x.trim() ? x.trim().slice(0, max) : null)
  const busy = (Array.isArray(v.busy) ? v.busy : [])
    .filter((b): b is BusyInterval => Boolean(b) && typeof b === 'object'
      && typeof (b as BusyInterval).start === 'string' && typeof (b as BusyInterval).end === 'string'
      && (b as BusyInterval).end > (b as BusyInterval).start)
    .slice(0, MAX_BUSY)
    .map(b => ({ start: b.start, end: b.end }))
  return { url: text(v.url, 2000), syncedAt: text(v.syncedAt, 40), error: text(v.error, 300), busy }
}

export async function getBusyCalendar(event: H3Event): Promise<BusyCalendar> {
  return parseBusyCalendar(await resolveSetting(event, BUSY_CALENDAR_KEY))
}

/** The busy times from a calendar file, read in the site's time zone. */
export function busyTimesFromIcal(text: string, timeZone: string, now: Date = new Date()): BusyInterval[] {
  return parseIcalBusyTimes(text, {
    fromIso: new Date(now.getTime() - 86_400_000).toISOString(),
    toIso: new Date(now.getTime() + DAYS_AHEAD * 86_400_000).toISOString(),
    max: MAX_BUSY,
    timeZone,
    toUtc: zonedToUtc,
  })
}

export interface BusySyncResult {
  ok: boolean
  busyCalendarUrl: string | null
  importedBusyCount: number
  error: string | null
}

/**
 * Links (a new `url`), refreshes (no `url`) or unlinks (`url: ''`) the calendar. Never throws
 * for a calendar that can't be read: the error is stored and returned, and the busy times
 * from the last good sync stay.
 */
export async function syncBusyCalendar(event: H3Event, url?: string): Promise<BusySyncResult> {
  const siteId = requireSiteId(event)
  const stored = await getBusyCalendar(event)

  if (url !== undefined && !url.trim()) {
    await saveSetting(event, BUSY_CALENDAR_KEY, null)
    return { ok: true, busyCalendarUrl: null, importedBusyCount: 0, error: null }
  }

  let target = stored.url
  if (url !== undefined) {
    target = normalizeFeedUrl(url.trim())
    if (!target) throw validationError('Paste an https:// (or webcal://) iCal feed address.')
  }
  if (!target) return { ok: true, busyCalendarUrl: null, importedBusyCount: 0, error: null }
  // A different calendar's busy times don't carry over to the new one.
  const previous = target === stored.url ? stored : { ...EMPTY, url: target }

  const now = new Date()
  try {
    // Appointments wording, not the holiday-let one (QA BUG-041).
    const text = await fetchIcal(target, undefined, 'Check the link is still your calendar\'s private iCal address.')
    const timeZone = (await getSiteInfo(event, siteId))?.timezone || 'UTC'
    const busy = busyTimesFromIcal(text, timeZone, now)
    await saveSetting(event, BUSY_CALENDAR_KEY, { url: target, syncedAt: now.toISOString(), error: null, busy })
    return { ok: true, busyCalendarUrl: target, importedBusyCount: busy.length, error: null }
  }
  catch (err) {
    const error = (err instanceof Error ? err.message : String(err)).slice(0, 300)
    await saveSetting(event, BUSY_CALENDAR_KEY, { ...previous, url: target, error })
    return { ok: false, busyCalendarUrl: target, importedBusyCount: previous.busy.length, error }
  }
}

/** The Sync button: like syncBusyCalendar(), but a calendar that can't be read is a 502. */
export async function syncBusyCalendarFromAdmin(event: H3Event, url: string): Promise<BusySyncResult> {
  const result = await syncBusyCalendar(event, url)
  if (!result.ok) throw httpError({ status: 502, message: result.error ?? 'The calendar couldn\'t be read.' })
  return result
}
