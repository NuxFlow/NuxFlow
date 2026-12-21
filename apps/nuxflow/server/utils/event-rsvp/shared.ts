import type { H3Event } from 'h3'
import type { eventRsvps } from '@nuxflow/db/schema'
import { signLink, verifyLink } from '../signed-links'
import { bookingOrigin } from '../class-passes'

/**
 * Bookings for events (`event_rsvps`), free and paid, one-off and repeating.
 *
 * Free: a visitor asks for places and gets an email; pressing the button in it confirms the
 * address, and only then does the booking take seats, so made-up addresses can't fill an
 * event. When it's full they join the waitlist, and a place freed by a cancellation goes to
 * whoever has waited longest.
 *
 * Paid by card: paying proves the address, so there's no email step. The seats are held
 * while the visitor is at Stripe (`held`), and the webhook turns that into a booking.
 *
 * Paid with a class pass: the emailed link is what proves it's their pass, so this goes
 * through the same confirm step as a free booking, and spends the credits at that point.
 *
 * Off a paid event's waitlist, a freed place can't simply be given: it's kept for them for
 * a while (`offered`) and they're emailed a link to pay.
 *
 * With no email provider set up nothing could ever be confirmed, so a free booking takes
 * effect straight away. Bookings aren't tied to accounts: the address is the identity.
 *
 * The code is split by what it does: shared.ts (limits, signed links), slots.ts (the event
 * and one date of it), seats.ts (taking seats, the waitlist), emails.ts, visitor.ts (a
 * visitor's booking and links), organiser.ts (refunds and the organiser's changes),
 * payments.ts (after Stripe, the hourly sweep) and my-bookings.ts (a visitor's own list).
 */

/** Most places one person can ask for. */
export const RSVP_MAX_SEATS = 10

/** Next dates of a repeating event offered for booking. */
export const BOOKABLE_DATES = 40

/** A confirmation isn't resent to the same address more often than this. */
export const EMAIL_RESEND_INTERVAL_MS = 2 * 60_000

/** Most people moved off a waitlist by one cancellation or capacity change. */
export const MAX_PROMOTIONS = 25

/** How long a visitor has at Stripe. Its minimum is 30 minutes. */
export const CHECKOUT_MINUTES = 31

/** A place is kept a little past the checkout's end, so a last-second payment always has one. */
export const HOLD_MS = (CHECKOUT_MINUTES + 5) * 60_000

/** How long someone offered a place off a paid waitlist has to take it. */
export const OFFER_MS = 24 * 3_600_000

/** Most bookings handled by one change to an event or one cancelled date. */
export const MAX_BOOKINGS_PER_CHANGE = 200

export type RsvpRow = typeof eventRsvps.$inferSelect
export type RsvpStatus = RsvpRow['status']

// ── Signed links ────────────────────────────────────────────────────────────
// Same scheme as the mailing list: nothing stored, and bound to its purpose so a link for
// confirming can't cancel.

export type LinkPurpose = 'confirm' | 'cancel' | 'pay' | 'ics'

export function rsvpToken(purpose: LinkPurpose, siteId: string, id: string): Promise<string> {
  return signLink('event-rsvp', purpose, siteId, id)
}

export async function verifyRsvpToken(purpose: LinkPurpose, siteId: string, id: string, token: string): Promise<boolean> {
  return verifyLink(token, 'event-rsvp', purpose, siteId, id)
}

export async function rsvpLink(event: H3Event, purpose: Exclude<LinkPurpose, 'ics'>, siteId: string, id: string): Promise<string> {
  const params = new URLSearchParams({ id, token: await rsvpToken(purpose, siteId, id) })
  const page = purpose === 'pay' ? '/booking/pay' : `/rsvp/${purpose}`
  return `${bookingOrigin(event)}${page}?${params}`
}
