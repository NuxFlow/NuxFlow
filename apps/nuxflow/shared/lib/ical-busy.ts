/**
 * Busy times out of someone's own calendar feed (Google Calendar, Apple iCloud, Outlook…), for
 * blocking out one-to-one appointment times (server/utils/appointment-busy-calendar.ts).
 * Import-free apart from its sibling, so the server sync and tests share it.
 *
 * What real feeds contain, and how each is read:
 * - `DTSTART:20261203T090000Z` — UTC.
 * - `DTSTART;TZID=Europe/London:20261203T090000` — a wall-clock time in that zone. Outlook
 *   writes Windows zone names (`GMT Standard Time`), mapped here; an unknown zone falls back
 *   to the site's own.
 * - `DTSTART:20261203T090000` (floating) and `DTSTART;VALUE=DATE:20261203` (all day) — the
 *   site's time zone, so an all-day "Off" blocks the practitioner's whole day.
 * - `RRULE` repeating events (DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, COUNT, UNTIL, BYDAY,
 *   BYMONTHDAY, BYMONTH), expanded on the wall clock so a 9:00 meeting stays at 9:00 across a
 *   clock change. `EXDATE` drops dates; a `RECURRENCE-ID` event replaces its date. A rule using
 *   anything else blocks only its first date rather than guessing.
 * - `STATUS:CANCELLED` and `TRANSP:TRANSPARENT` ("show as free") block nothing.
 *
 * Wall-clock → UTC conversion is passed in (`toUtc`, normally `zonedToUtc` from
 * @nuxflow/canvas/events), like `freeTimes()` in appointments.ts.
 */
import { isValidIsoDate, mergeRanges, unfold } from './ical-import'

export interface BusyInterval {
  /** ISO instant */
  start: string
  /** ISO instant */
  end: string
}

export interface BusyParseOptions {
  fromIso?: string
  toIso?: string
  /** Most intervals kept (the soonest), after merging. */
  max?: number
  /** The site's time zone: floating times, all-day dates and unknown zones. Default UTC. */
  timeZone?: string
  /** `YYYY-MM-DDTHH:MM` on the clock of `timeZone` → ISO instant. Default: read as UTC. */
  toUtc?: (wallClock: string, timeZone: string) => string | null
}

/** Occurrences looked at per repeating event, so a daily event since 2010 can't run forever. */
const MAX_PERIODS = 6000
/** Intervals gathered before merging. */
const MAX_COLLECTED = 5000
const DAY_MS = 86_400_000

type Stamp =
  | { kind: 'date'; date: string }
  | { kind: 'utc'; date: string; time: string }
  | { kind: 'local'; date: string; time: string; tz: string }

interface Prop { name: string; params: Record<string, string>; value: string }

// ── Time zones ──────────────────────────────────────────────────────────────

/** The Windows zone names Outlook and Exchange write, for the zones people mostly use. */
const WINDOWS_ZONES: Record<string, string> = {
  'UTC': 'UTC',
  'Coordinated Universal Time': 'UTC',
  'GMT Standard Time': 'Europe/London',
  'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Romance Standard Time': 'Europe/Paris',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Central European Standard Time': 'Europe/Warsaw',
  'E. Europe Standard Time': 'Europe/Chisinau',
  'FLE Standard Time': 'Europe/Kiev',
  'GTB Standard Time': 'Europe/Bucharest',
  'Russian Standard Time': 'Europe/Moscow',
  'Turkey Standard Time': 'Europe/Istanbul',
  'Israel Standard Time': 'Asia/Jerusalem',
  'Egypt Standard Time': 'Africa/Cairo',
  'South Africa Standard Time': 'Africa/Johannesburg',
  'W. Central Africa Standard Time': 'Africa/Lagos',
  'E. Africa Standard Time': 'Africa/Nairobi',
  'Morocco Standard Time': 'Africa/Casablanca',
  'Arab Standard Time': 'Asia/Riyadh',
  'Arabian Standard Time': 'Asia/Dubai',
  'Iran Standard Time': 'Asia/Tehran',
  'Pakistan Standard Time': 'Asia/Karachi',
  'India Standard Time': 'Asia/Kolkata',
  'Bangladesh Standard Time': 'Asia/Dhaka',
  'SE Asia Standard Time': 'Asia/Bangkok',
  'China Standard Time': 'Asia/Shanghai',
  'Singapore Standard Time': 'Asia/Singapore',
  'Taipei Standard Time': 'Asia/Taipei',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'Korea Standard Time': 'Asia/Seoul',
  'W. Australia Standard Time': 'Australia/Perth',
  'Cen. Australia Standard Time': 'Australia/Adelaide',
  'E. Australia Standard Time': 'Australia/Brisbane',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'New Zealand Standard Time': 'Pacific/Auckland',
  'Atlantic Standard Time': 'America/Halifax',
  'Newfoundland Standard Time': 'America/St_Johns',
  'Eastern Standard Time': 'America/New_York',
  'Central Standard Time': 'America/Chicago',
  'Canada Central Standard Time': 'America/Regina',
  'Central Standard Time (Mexico)': 'America/Mexico_City',
  'Mountain Standard Time': 'America/Denver',
  'US Mountain Standard Time': 'America/Phoenix',
  'Pacific Standard Time': 'America/Los_Angeles',
  'Alaskan Standard Time': 'America/Anchorage',
  'Hawaiian Standard Time': 'Pacific/Honolulu',
  'SA Pacific Standard Time': 'America/Bogota',
  'E. South America Standard Time': 'America/Sao_Paulo',
  'Argentina Standard Time': 'America/Argentina/Buenos_Aires',
}

const zoneCache = new Map<string, boolean>()

function isKnownZone(id: string): boolean {
  let known = zoneCache.get(id)
  if (known === undefined) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: id })
      known = true
    }
    catch {
      known = false
    }
    zoneCache.set(id, known)
  }
  return known
}

/** A TZID parameter as an IANA zone, or the site's zone when it can't be recognised. */
export function resolveTimeZone(tzid: string, fallback: string): string {
  const id = tzid.trim().replace(/^"|"$/g, '').trim()
  if (!id) return fallback
  if (WINDOWS_ZONES[id]) return WINDOWS_ZONES[id]!
  // "/mozilla.org/20071231_1/Europe/London" and similar prefixed forms.
  const parts = id.split('/').filter(Boolean)
  for (let i = 0; i < parts.length; i++) {
    const candidate = parts.slice(i).join('/')
    if (/^[a-z_]/i.test(candidate) && isKnownZone(candidate)) return candidate
  }
  return fallback
}

// ── Reading lines ───────────────────────────────────────────────────────────

/** "NAME;A=1;B="x:y":value" — the first colon outside quotes ends the parameters. */
function readProp(line: string): Prop | null {
  let quoted = false
  let colon = -1
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '"') quoted = !quoted
    else if (c === ':' && !quoted) {
      colon = i
      break
    }
  }
  if (colon < 0) return null
  const head = line.slice(0, colon)
  const params: Record<string, string> = {}
  const pieces = head.match(/(?:[^;"]|"[^"]*")+/g) ?? []
  const name = (pieces.shift() ?? '').toUpperCase()
  for (const piece of pieces) {
    const eq = piece.indexOf('=')
    if (eq > 0) params[piece.slice(0, eq).toUpperCase()] = piece.slice(eq + 1)
  }
  return { name, params, value: line.slice(colon + 1) }
}

const STAMP_RE = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/

function readStamps(prop: Prop, siteZone: string): Stamp[] {
  const tz = prop.params.TZID ? resolveTimeZone(prop.params.TZID, siteZone) : siteZone
  const out: Stamp[] = []
  for (const raw of prop.value.split(',')) {
    const m = STAMP_RE.exec(raw.trim())
    if (!m) continue
    const date = `${m[1]}-${m[2]}-${m[3]}`
    if (!isValidIsoDate(date)) continue
    if (m[4] === undefined) out.push({ kind: 'date', date })
    else if (m[7]) out.push({ kind: 'utc', date, time: `${m[4]}:${m[5]}:${m[6]}` })
    else out.push({ kind: 'local', date, time: `${m[4]}:${m[5]}:${m[6]}`, tz })
  }
  return out
}

// ── Dates ───────────────────────────────────────────────────────────────────

const dayIndex = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / DAY_MS)
const fromIndex = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10)
const addDays = (date: string, days: number) => fromIndex(dayIndex(date) + days)
/** 0 = Monday … 6 = Sunday. */
const weekdayOf = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate()
const ymd = (y: number, m: number, d: number) => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`

const WEEKDAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']

// ── Repeat rules ────────────────────────────────────────────────────────────

interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'
  interval: number
  count: number | null
  until: Stamp | null
  byDay: Array<{ n: number; wd: number }>
  byMonthDay: number[]
  byMonth: number[]
}

/** Null when the rule uses something not handled: the event then blocks only its first date. */
function parseRule(value: string, siteZone: string): Rule | null {
  const parts: Record<string, string> = {}
  for (const piece of value.split(';')) {
    const eq = piece.indexOf('=')
    if (eq > 0) parts[piece.slice(0, eq).trim().toUpperCase()] = piece.slice(eq + 1).trim().toUpperCase()
  }
  const freq = parts.FREQ
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null
  if (parts.BYSETPOS || parts.BYHOUR || parts.BYMINUTE || parts.BYSECOND || parts.BYWEEKNO || parts.BYYEARDAY) return null
  const interval = Math.max(1, Math.min(1000, Number.parseInt(parts.INTERVAL ?? '1', 10) || 1))
  const count = parts.COUNT ? Math.max(1, Number.parseInt(parts.COUNT, 10) || 1) : null
  const until = parts.UNTIL ? readStamps({ name: 'UNTIL', params: {}, value: parts.UNTIL }, siteZone)[0] ?? null : null
  const byDay: Rule['byDay'] = []
  for (const code of (parts.BYDAY ?? '').split(',').filter(Boolean)) {
    const m = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.exec(code)
    if (!m) return null
    byDay.push({ n: m[1] ? Number.parseInt(m[1], 10) : 0, wd: WEEKDAY_CODES.indexOf(m[2]!) })
  }
  const numbers = (list: string | undefined, lo: number, hi: number) => {
    const out: number[] = []
    for (const v of (list ?? '').split(',').filter(Boolean)) {
      const n = Number.parseInt(v, 10)
      if (!Number.isFinite(n) || Math.abs(n) < lo || Math.abs(n) > hi) return null
      out.push(n)
    }
    return out
  }
  const byMonthDay = numbers(parts.BYMONTHDAY, 1, 31)
  const byMonth = numbers(parts.BYMONTH, 1, 12)
  if (!byMonthDay || !byMonth || byMonth.some(n => n < 0)) return null
  return { freq, interval, count, until, byDay, byMonthDay, byMonth }
}

/** The dates one month offers under the rule's BYDAY / BYMONTHDAY, sorted. */
function datesInMonth(y: number, m: number, rule: Rule, startDay: number): string[] {
  const dim = daysInMonth(y, m)
  let days: number[]
  if (rule.byMonthDay.length) {
    days = rule.byMonthDay.map(d => (d > 0 ? d : dim + d + 1)).filter(d => d >= 1 && d <= dim)
  }
  else if (rule.byDay.length) {
    days = []
    const firstWd = weekdayOf(ymd(y, m, 1))
    for (const { n, wd } of rule.byDay) {
      const all: number[] = []
      for (let d = 1 + ((wd - firstWd + 7) % 7); d <= dim; d += 7) all.push(d)
      if (n === 0) days.push(...all)
      else {
        const pick = n > 0 ? all[n - 1] : all[all.length + n]
        if (pick !== undefined) days.push(pick)
      }
    }
  }
  else {
    days = startDay <= dim ? [startDay] : []
  }
  return [...new Set(days)].sort((a, b) => a - b).map(d => ymd(y, m, d))
}

/** Period k's first date (for knowing when to stop) and the dates it offers. */
function period(rule: Rule, k: number, start: string): { first: string; dates: string[] } {
  const [sy, sm, sd] = start.split('-').map(Number) as [number, number, number]
  switch (rule.freq) {
    case 'DAILY': {
      const date = addDays(start, k * rule.interval)
      const ok = !rule.byDay.length || rule.byDay.some(d => d.wd === weekdayOf(date))
      return { first: date, dates: ok ? [date] : [] }
    }
    case 'WEEKLY': {
      const monday = dayIndex(start) - weekdayOf(start) + k * rule.interval * 7
      const weekdays = rule.byDay.length ? rule.byDay.map(d => d.wd) : [weekdayOf(start)]
      return { first: fromIndex(monday), dates: [...new Set(weekdays)].sort((a, b) => a - b).map(wd => fromIndex(monday + wd)) }
    }
    case 'MONTHLY': {
      const total = sm - 1 + k * rule.interval
      const y = sy + Math.floor(total / 12)
      const m = (total % 12) + 1
      const ok = !rule.byMonth.length || rule.byMonth.includes(m)
      return { first: ymd(y, m, 1), dates: ok ? datesInMonth(y, m, rule, sd) : [] }
    }
    case 'YEARLY': {
      const y = sy + k * rule.interval
      const months = rule.byMonth.length ? [...rule.byMonth].sort((a, b) => a - b) : [sm]
      return { first: ymd(y, 1, 1), dates: months.flatMap(m => datesInMonth(y, m, rule, sd)) }
    }
  }
}

// ── Reading the feed ────────────────────────────────────────────────────────

export function parseIcalBusyTimes(text: string, opts: BusyParseOptions = {}): BusyInterval[] {
  const siteZone = opts.timeZone || 'UTC'
  const max = opts.max ?? 1000
  const toUtc = opts.toUtc ?? ((wall: string) => `${wall}:00.000Z`)
  const fromIso = opts.fromIso ?? ''
  const toIso = opts.toIso ?? ''
  // The dates worth generating, with a day's margin each side for time-zone offsets.
  const firstDay = fromIso ? addDays(fromIso.slice(0, 10), -2) : ''
  const lastDay = toIso ? addDays(toIso.slice(0, 10), 2) : ''

  const instant = (s: Stamp): string | null => {
    if (s.kind === 'utc') return `${s.date}T${s.time}.000Z`
    const iso = toUtc(`${s.date}T${s.kind === 'date' ? '00:00' : s.time.slice(0, 5)}`, s.kind === 'date' ? siteZone : s.tz)
    if (!iso) return null
    const seconds = s.kind === 'date' ? 0 : Number(s.time.slice(6, 8)) || 0
    return seconds ? new Date(Date.parse(iso) + seconds * 1000).toISOString() : iso
  }
  /** How an occurrence is matched against EXDATE and RECURRENCE-ID. */
  const keyOf = (s: Stamp) => (s.kind === 'date' ? `D${s.date}` : instant(s))

  // Gather each VEVENT's properties, skipping anything nested in it (alarms).
  const events: Prop[][] = []
  let current: Prop[] | null = null
  let nested = 0
  for (const raw of unfold(text)) {
    const line = raw.trimEnd()
    const upper = line.toUpperCase()
    if (upper === 'BEGIN:VEVENT') {
      current = []
      nested = 0
      continue
    }
    if (upper === 'END:VEVENT') {
      if (current) events.push(current)
      current = null
      continue
    }
    if (!current) continue
    if (upper.startsWith('BEGIN:')) {
      nested++
      continue
    }
    if (upper.startsWith('END:')) {
      nested = Math.max(0, nested - 1)
      continue
    }
    if (nested) continue
    const prop = readProp(line)
    if (prop) current.push(prop)
  }

  // A moved or cancelled single date of a repeating event replaces that date of the series.
  const replaced = new Set<string>()
  for (const props of events) {
    const uid = props.find(p => p.name === 'UID')?.value.trim()
    const rid = props.find(p => p.name === 'RECURRENCE-ID')
    const stamp = rid ? readStamps(rid, siteZone)[0] : undefined
    const key = stamp ? keyOf(stamp) : null
    if (uid && key) replaced.add(`${uid}|${key}`)
  }

  const collected: BusyInterval[] = []
  const add = (start: string | null, end: string | null) => {
    if (!start || !end || end <= start) return
    if (fromIso && end <= fromIso) return
    if (toIso && start >= toIso) return
    collected.push({ start, end })
  }

  for (const props of events) {
    if (collected.length >= MAX_COLLECTED) break
    const get = (name: string) => props.find(p => p.name === name)
    if (get('STATUS')?.value.trim().toUpperCase() === 'CANCELLED') continue
    if (get('TRANSP')?.value.trim().toUpperCase() === 'TRANSPARENT') continue
    const dtstartProp = get('DTSTART')
    const start = dtstartProp ? readStamps(dtstartProp, siteZone)[0] : undefined
    if (!start) continue

    // How long each occurrence is: whole days for an all-day event, otherwise milliseconds.
    const dtendProp = get('DTEND')
    const end = dtendProp ? readStamps(dtendProp, siteZone)[0] : undefined
    const duration = parseDuration(get('DURATION')?.value)
    let days = 1
    let ms = 3_600_000
    if (start.kind === 'date') {
      if (end?.kind === 'date') days = dayIndex(end.date) - dayIndex(start.date)
      else if (duration) days = Math.round(duration / DAY_MS)
      if (days < 1) days = 1
    }
    else {
      const s = instant(start)
      const e = end ? instant(end) : null
      if (s && e && e > s) ms = Date.parse(e) - Date.parse(s)
      else if (duration && duration > 0) ms = duration
    }
    const endOf = (occ: Stamp, startIso: string): string | null => occ.kind === 'date'
      ? instant({ kind: 'date', date: addDays(occ.date, days) })
      : new Date(Date.parse(startIso) + ms).toISOString()

    const rruleProp = get('RRULE')
    const rule = rruleProp ? parseRule(rruleProp.value, siteZone) : null
    // An override (it has a RECURRENCE-ID) is a single date in its own right.
    if (!rule || get('RECURRENCE-ID')) {
      const s = instant(start)
      if (s) add(s, endOf(start, s))
      continue
    }

    const uid = get('UID')?.value.trim() ?? ''
    const excluded = new Set<string>()
    for (const p of props) {
      if (p.name !== 'EXDATE') continue
      for (const stamp of readStamps(p, siteZone)) {
        const key = keyOf(stamp)
        if (key) excluded.add(key)
      }
    }
    const untilInstant = rule.until?.kind === 'utc' ? instant(rule.until) : null

    let seen = 0
    let done = false
    for (let k = 0; k < MAX_PERIODS && !done; k++) {
      const { first, dates } = period(rule, k, start.date)
      if (lastDay && first > lastDay) break
      for (const date of dates) {
        if (date < start.date) continue
        seen++
        if (rule.count && seen > rule.count) {
          done = true
          break
        }
        const occ: Stamp = { ...start, date }
        // UNTIL: a date compares by date, a wall-clock time by wall clock, UTC by instant.
        if (rule.until) {
          const u = rule.until
          if (u.kind === 'date' && date > u.date) { done = true; break }
          if (u.kind === 'local' && `${date}T${start.kind === 'date' ? '00:00:00' : (start as { time: string }).time}` > `${u.date}T${u.time}`) { done = true; break }
          if (u.kind === 'utc' && date > addDays(u.date, 1)) { done = true; break }
        }
        if (lastDay && date > lastDay) {
          done = true
          break
        }
        if (firstDay && date < firstDay) continue
        const s = instant(occ)
        if (!s) continue
        if (untilInstant && s > untilInstant) {
          done = true
          break
        }
        const key = occ.kind === 'date' ? `D${date}` : s
        if (excluded.has(key) || replaced.has(`${uid}|${key}`)) continue
        add(s, endOf(occ, s))
        if (collected.length >= MAX_COLLECTED) {
          done = true
          break
        }
      }
    }
  }

  return mergeRanges(collected).slice(0, max)
}

/** "PT1H30M", "P1D", "P2W" → milliseconds. Null when unreadable or negative. */
function parseDuration(value: string | undefined): number | null {
  const m = value ? /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim().toUpperCase()) : null
  if (!m) return null
  const [, w, d, h, mi, s] = m.map(v => Number(v) || 0) as number[]
  const total = ((((w! * 7 + d!) * 24 + h!) * 60 + mi!) * 60 + s!) * 1000
  return total > 0 ? total : null
}
