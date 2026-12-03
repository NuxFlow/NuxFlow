/**
 * Holiday-let enquiries (the Availability block, and NuxFlow's server/utils/stay-enquiry.ts): what the Availability calendar block's
 * enquiry settings mean, and the date rules both the block and the server use. Import-free.
 * Dates are YYYY-MM-DD; `leave` is the day guests go (not a night stayed).
 */

export const STAY_LIMITS = {
  maxNights: 60,
  maxGuests: 50,
  message: 2000,
} as const

export interface StayEnquirySettings {
  enabled: boolean
  /** Fewest nights an enquiry can be for. */
  minNights: number
  /** Most guests the form offers. */
  maxGuests: number
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (value === '' || value === null || value === undefined || !Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

/** The block's props as enquiry settings. Never throws. */
export function parseStayEnquiry(props: Record<string, unknown> | null | undefined): StayEnquirySettings {
  const p = props ?? {}
  return {
    enabled: p.enquiries === true || p.enquiries === 'true',
    minNights: clamp(p.minNights, 1, STAY_LIMITS.maxNights, 1),
    maxGuests: clamp(p.maxGuests, 1, STAY_LIMITS.maxGuests, 6),
  }
}

export function nightsBetween(arrive: string, leave: string): number {
  return Math.round((Date.parse(`${leave}T00:00:00Z`) - Date.parse(`${arrive}T00:00:00Z`)) / 86_400_000)
}

/** Booked ranges (`end` exclusive) that share a night with the stay. */
export function stayClashes(arrive: string, leave: string, booked: ReadonlyArray<{ start: string; end: string }>): boolean {
  return booked.some(r => r.start < leave && r.end > arrive)
}

/**
 * Why these dates can't be asked for, in words for the visitor, or null when they're fine.
 * `today` is the site's.
 */
export function stayProblem(arrive: string, leave: string, today: string, settings: Pick<StayEnquirySettings, 'minNights'>, booked: ReadonlyArray<{ start: string; end: string }>): string | null {
  const day = /^\d{4}-\d{2}-\d{2}$/
  if (!day.test(arrive) || !day.test(leave) || Number.isNaN(Date.parse(arrive)) || Number.isNaN(Date.parse(leave))) return 'Please choose your dates.'
  if (arrive < today) return 'Your arrival date has passed. Please choose new dates.'
  const nights = nightsBetween(arrive, leave)
  if (nights < 1) return 'Please choose a departure date after your arrival.'
  if (nights < settings.minNights) return `The minimum stay is ${settings.minNights} nights.`
  if (nights > STAY_LIMITS.maxNights) return `Please get in touch about stays longer than ${STAY_LIMITS.maxNights} nights.`
  if (stayClashes(arrive, leave, booked)) return 'Some of those nights are already booked. Please choose other dates.'
  return null
}
