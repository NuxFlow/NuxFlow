/**
 * When booking reminders go out (events and appointments), import-free so the editor, the
 * settings tab and the hourly sweeps agree. Two reminders at most: the first `first` hours
 * before (default 24, 0 = none) and an optional second, closer one (0 = none). The sweeps run
 * hourly, so a reminder goes out up to an hour after its moment.
 *
 * A reminder is skipped when the booking was made less than half its lead time before the
 * start: someone who books at 9:00 for a 13:00 class has just had the booking email.
 */

export const DEFAULT_FIRST_REMINDER_HOURS = 24
/** Two weeks. */
export const MAX_REMINDER_HOURS = 336

export interface ReminderTiming {
  /** Hours before the start; 0 = no first reminder. */
  first: number
  /** Hours before the start, less than `first`; 0 = no second reminder. */
  second: number
}

function hours(value: unknown, fallback: number): number {
  if (value === null || value === undefined || value === '') return fallback
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(0, Math.min(MAX_REMINDER_HOURS, Math.round(n)))
}

/** The stored numbers (null = not set) as the timing used. A second not before the first is dropped. */
export function reminderTiming(first: unknown, second: unknown): ReminderTiming {
  const f = hours(first, DEFAULT_FIRST_REMINDER_HOURS)
  const s = hours(second, 0)
  return { first: f, second: f > 0 && s >= f ? 0 : s }
}

/** "1 day", "2 hours", "3 days 4 hours": for the editor's hints. */
export function reminderHoursText(h: number): string {
  if (h <= 0) return 'none'
  const days = Math.floor(h / 24)
  const rest = h % 24
  const parts = []
  if (days) parts.push(`${days} ${days === 1 ? 'day' : 'days'}`)
  if (rest) parts.push(`${rest} ${rest === 1 ? 'hour' : 'hours'}`)
  return parts.join(' ')
}
