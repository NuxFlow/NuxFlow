import { formatAmount } from '@nuxflow/canvas/money'

/**
 * Shared currency formatter for membership tier prices — used by every surface that
 * renders a tier's price (Paywall, MembershipsBlock, the account page's active-plan
 * summary) so a future formatting change (e.g. locale-awareness beyond hardcoded 'en')
 * only needs to be made once instead of drifting across independent copies.
 */
export function formatPrice(price: number, currency: string): string {
  // A fixed language, so the server render and the browser agree (public pages are cached).
  return formatAmount(price, currency, 'en')
}

/**
 * Shared byte-count formatter — used by every admin surface that displays a file/media
 * size (media library, video library, the super-admin database stats page) so the same
 * unit thresholds and decimal precision aren't reimplemented independently.
 */
export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = -1
  do {
    value /= 1024
    unit++
  } while (value >= 1024 && unit < units.length - 1)
  return `${value.toFixed(value < 10 ? 2 : 1)} ${units[unit]}`
}

/**
 * Shared video-duration formatter (m:ss) — used by both the video library grid card
 * and its detail modal so the two stay in sync.
 */
export function formatDuration(seconds: number | null): string {
  if (seconds === null) return '--:--'
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

/**
 * D1 `datetime('now')` columns are UTC strings with a space and no zone
 * ("2026-09-25 14:03:00"). Parsed as-is, most browsers read them as local time and
 * Safari rejects the space outright — normalise to ISO-8601 UTC first.
 */
export function parseDbDate(value: string): Date {
  return new Date(/z|[+-]\d\d:?\d\d$/i.test(value) ? value : `${value.replace(' ', 'T')}Z`)
}

type DateInput = string | Date | null | undefined

function toValidDate(value: DateInput): Date | null {
  if (!value) return null
  const d = value instanceof Date ? value : parseDbDate(value)
  return Number.isNaN(d.getTime()) ? null : d
}

/**
 * "October 22, 2026" — a given locale (default English, or the page's language) and UTC, so
 * the server and the visitor's browser render the same text (any difference is a hydration
 * mismatch). For public and account pages.
 */
export function formatDate(value: DateInput, fallback = '—', locale = 'en'): string {
  const d = toValidDate(value)
  if (!d) return fallback
  try {
    return d.toLocaleDateString(locale, { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
  }
  catch {
    return d.toLocaleDateString('en', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
  }
}

/** A date in the viewer's own locale and timezone — for admin screens. */
export function formatLocalDate(value: DateInput, fallback = '—'): string {
  const d = toValidDate(value)
  return d ? d.toLocaleDateString(undefined, { dateStyle: 'medium' }) : fallback
}

/** A date and time in the viewer's own locale and timezone — for admin screens. */
export function formatLocalDateTime(value: DateInput, fallback = '—'): string {
  const d = toValidDate(value)
  return d ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : fallback
}

/**
 * An EXIF date ("2026:12:10 09:30:00", the camera's own clock, no time zone) as a readable
 * date and time, shown exactly as the camera recorded it (QA GAP-012).
 */
export function formatExifDate(value: string | null | undefined): string {
  const m = value?.match(/^(\d{4})[:-](\d{2})[:-](\d{2})(?:[ T](\d{2}):(\d{2}))?/)
  if (!m) return value ?? ''
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0)))
  if (Number.isNaN(d.getTime())) return value ?? ''
  return d.toLocaleString(undefined, m[4] ? { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' } : { dateStyle: 'medium', timeZone: 'UTC' })
}

/**
 * A name as it reads mid-sentence: "Blog Posts" → "blog posts", but acronyms keep their
 * capitals ("QA properties" stays, not "qa properties" — QA GAP-004).
 */
export function inSentence(name: string): string {
  return name.split(/(\s+)/).map(word => /^[A-Z0-9]{2,}s?$/.test(word) ? word : word.toLowerCase()).join('')
}
