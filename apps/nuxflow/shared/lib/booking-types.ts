// Booking shapes: event RSVPs and paid places (server/utils/event-rsvp.ts), one-to-one
// appointments (server/utils/appointments.ts), a visitor's own list (/booking/my), and the
// staff lists at the end (attendees, appointments, class pass holders). The server
// functions and routes that build them are declared to return these. Import-free apart
// from type-only imports (erased from the browser bundle).
import type { eventRsvps } from '@nuxflow/db/schema'

// ── Events ──────────────────────────────────────────────────────────────────

/** The `event_rsvps.status` column's values. */
export type RsvpStatus = typeof eventRsvps.$inferSelect['status']
/** Whether a date can still be booked: places left, waitlist only, or not at all. */
export type RsvpState = 'open' | 'waitlist' | 'closed'
export type BookingMethod = 'card' | 'pass'
export type RsvpPaymentMethod = BookingMethod | 'door'

/** One date of a repeating event, as the booking form lists it. */
export interface BookableDate {
  date: string
  when: string
  state: RsvpState
  spotsLeft: number | null
  maxSeats: number
}

/** What an event's booking form needs (publicRsvpState()). The page is cached, so this is fetched live. */
export interface RsvpPublicState {
  enabled: boolean
  state: RsvpState
  spotsLeft: number | null
  maxSeats: number
  price: number | null
  currency: string | null
  canPayByCard: boolean
  canUsePass: boolean
  /** Sessions a pass pays per place, when a pass can be used. */
  passCredits: number | null
  cancelHours: number | null
  /** A repeating event's next dates. Null for a one-off. */
  dates: BookableDate[] | null
}

/** What happens after booking a place. */
export interface RsvpAnswer {
  status: 'pending' | 'confirmed' | 'waitlist' | 'checkout'
  /** Where to send the visitor to pay, with `checkout`. */
  url?: string
}

/** What a confirm, cancel or pay link did. */
export interface RsvpLinkResult {
  /** `started`: a cancel link used once the event (that date) has begun. */
  status: RsvpStatus | 'closed' | 'no_pass' | 'checkout' | 'started'
  title: string
  when: string
  path: string
  /** Where to send the visitor to pay, with `checkout`. */
  url?: string
  /** How to pay for a place being kept for them. */
  payUrl?: string
}

/** What cancelling now gives back. */
export interface CancelTerms {
  /** Null when nothing was paid, or it's too late. */
  refund: BookingMethod | null
  /** Paid, but past the point of getting anything back. */
  tooLate: boolean
  /** Last moment to cancel for a refund, when that's before the start. */
  deadline: string | null
  /** Paid with a pass that has since expired or been refunded: its sessions can't be reused. */
  passExpired?: boolean
}

/** What the cancel and pay pages show before anything is pressed (describeRsvpLink()). */
export interface RsvpLinkDetails extends RsvpLinkResult {
  seats: number
  /** Pass sessions this booking used (and would get back), for "2 sessions go back". */
  creditsSpent?: number
  terms: CancelTerms
  amount: number | null
  currency: string
  canPayByCard: boolean
  canUsePass: boolean
  holdExpiresAt: string | null
}

// ── Appointments ────────────────────────────────────────────────────────────

export type AppointmentStatus = 'draft' | 'pending' | 'held' | 'requested' | 'confirmed' | 'cancelled'

/** The service an Appointment block offers, as the booking form shows it. */
export interface PublicService {
  name: string
  duration: number
  durationText: string
  price: number | null
  currency: string
  cancelHours: number
  canPayByCard: boolean
  /** Where it happens ('' when not given). The video link is never sent to the page. */
  location: string
  /** Show the times in the visitor's own time zone (an online service). */
  visitorTime: boolean
  /** The business approves each booking before it's confirmed. */
  approval: boolean
}

/** One day's free start times. */
export interface AppointmentDay {
  date: string
  times: { start: string; time: string }[]
}

/** A page of free times for an Appointment block. */
export interface AppointmentFreeTimes {
  service: PublicService
  timeZone: string
  days: AppointmentDay[]
  /** The site sends a thank-you afterwards, so the form must offer a way to say no to it. */
  followUp: boolean
  /** The first day of the page before and after, or null at either end. */
  previous: string | null
  next: string | null
}

export interface BookingAnswer {
  /** requested: sent to the business to approve (no email step, as there's no email provider). */
  status: 'pending' | 'requested' | 'confirmed' | 'checkout'
  url?: string
  id: string
}

/** What an appointment's confirm or cancel link did, or would do. */
export interface AppointmentLinkResult {
  status: AppointmentStatus | 'taken'
  service: string
  when: string
  path: string
  /** Cancel page: what cancelling now gives back. */
  refund?: boolean
  tooLate?: boolean
  /** "Stop these emails" page: already stopped for this address. */
  stopped?: boolean
}

// ── A visitor's own list (/booking/my) ──────────────────────────────────────

export interface MyBookings {
  bookings: {
    id: string
    seats: number
    status: RsvpStatus
    title: string
    when: string
    location: string | null
    cancelUrl: string
    payUrl: string | null
  }[]
  appointments: {
    id: string
    service: string
    when: string
    status: AppointmentStatus
    cancelUrl: string
    /** Set while it waits for the person to confirm (free bookings). */
    confirmUrl: string | null
  }[]
  passes: {
    id: string
    name: string
    creditsLeft: number
    creditsTotal: number
    expiresAt: string | null
    status: 'active' | 'refunded'
    /** The kinds of class it can be spent on (term names). Empty: any class. */
    onlyFor: string[]
  }[]
  /** Paid orders (shop, bookings, passes…), newest first, each with its signed order link. */
  orders: {
    id: string
    number: number
    /** "2 December 2026". */
    date: string
    /** "2 × Mug and 1 more". */
    items: string
    total: string
    status: 'paid' | 'partially_refunded' | 'refunded'
    url: string
  }[]
}

// ── Staff lists ─────────────────────────────────────────────────────────────

/** Whether someone came to what they booked. Null: not marked. */
/** A card payment's discount (code typed on Stripe's page) and tax, major units; null when none. */
export interface PaymentExtras {
  amountDiscount: number | null
  discountCode: string | null
  amountTax: number | null
}

export type Attendance = 'attended' | 'no_show' | null

/** One booking on Admin → an event → Attendees (GET /api/v1/rsvps). */
export interface AdminRsvp {
  id: string
  name: string
  email: string
  seats: number
  status: RsvpStatus
  /** The date of a repeating event; empty for a one-off. */
  occurrenceDate: string
  paymentMethod: RsvpPaymentMethod | null
  paymentStatus: 'paid' | 'refunded' | null
  amountPaid: number | null
  currency: string | null
  /** Class pass credits used for it. */
  creditsSpent: number
  /** Marked by the team on the attendee list or Today's bookings. */
  attendance: Attendance
  /** What a Stripe discount code took off, and the code; tax Stripe Tax worked out. */
  amountDiscount: number | null
  discountCode: string | null
  amountTax: number | null
  createdAt: string
}

export interface AdminRsvpList {
  event: {
    id: string
    title: string
    eventStartAt: string | null
    eventEndAt: string | null
    eventAllDay: boolean | null
    eventRsvpEnabled: boolean | null
    eventRsvpCapacity: number | null
    eventPrice: number | null
    timeZone: string
  }
  rsvps: AdminRsvp[]
  counts: Record<RsvpStatus, number>
  /** A repeating event's dates. Null for a one-off. */
  dates: { date: string; when: string }[] | null
}

/** Admin → Bookings (GET /api/v1/rsvps with no event): upcoming events taking bookings. */
export interface AdminBookingsOverview {
  events: {
    id: string
    title: string
    status: string
    /** The next date, in words, in the site's time zone. */
    nextDate: string
    repeats: boolean
    /** Places per date; null = no limit. */
    capacity: number | null
    paid: boolean
    /** Places taken on the dates still to come (for a series, all of them together). */
    confirmed: number
    waitlist: number
    /** Asked for, waiting for the person to confirm by email. */
    pending: number
  }[]
}

/** One row of Admin → Appointments (GET /_nuxflow/appointments?team=, listAppointments()). */
export interface AdminAppointment {
  id: string
  service: string
  startsAt: string
  /** In the site's time zone and language. */
  when: string
  name: string
  email: string
  phone: string
  note: string
  /** Drafts (a booking still being made) are never listed. */
  status: Exclude<AppointmentStatus, 'draft'>
  price: number | null
  currency: string | null
  paymentStatus: 'paid' | 'refunded' | null
  /** Marked from this list or Today's bookings, confirmed appointments only. */
  attendance: Attendance
}

export interface AdminAppointmentList {
  timeZone: string
  /** The site sends a thank-you after appointments (Settings → Appointments). */
  followUp: boolean
  appointments: AdminAppointment[]
  /** Subscribable iCal feed URL for staff (HMAC-signed). */
  calendarFeedUrl?: string
  /** External busy calendar URL imported to block appointment slots. */
  busyCalendarUrl?: string | null
  busyCalendarSyncedAt?: string | null
  busyCalendarError?: string | null
  importedBusyCount?: number
}

/** Someone's class pass, on Admin → Class passes (GET /api/v1/class-passes `holdings`). */
export interface ClassPassHolding {
  id: string
  passName: string
  email: string
  name: string
  creditsTotal: number
  creditsUsed: number
  expiresAt: string | null
  status: 'active' | 'refunded'
  amountPaid: number
  amountRefunded: number
  currency: string
  stripeSessionId: string | null
  stripePaymentIntentId: string | null
  /** Term ids it can be spent on, copied from the pass. Null: any class. */
  allowedTermIds: string[] | null
  amountDiscount: number | null
  discountCode: string | null
  amountTax: number | null
  createdAt: string
}

/** One person on Admin → Today's bookings (GET /_nuxflow/bookings-today). */
export interface DayListPerson {
  /** The booking's id (an RSVP or an appointment). */
  id: string
  name: string
  email: string
  phone: string
  /** Places on this booking (always 1 for an appointment). */
  seats: number
  /** How it's paid: 'card', 'pass', 'door', or null for free/not paid yet. */
  paymentMethod: string | null
  paymentStatus: 'paid' | 'refunded' | null
  /** What's still owed at the door for a priced booking, in major units; null when nothing. */
  dueAtDoor: number | null
  currency: string | null
  note: string
  attended: boolean
  attendance: Attendance
}

/** An event date or an appointment on that day, with who's booked. */
export interface DayListEntry {
  kind: 'event' | 'appointment'
  /** Unique on the page: the event + date, or the appointment id. */
  key: string
  title: string
  /** Formatted in the site's time zone. */
  when: string
  startsAt: string
  location: string
  /** The event's attendee list or the appointments page. */
  adminUrl: string
  status: 'postponed' | 'cancelled' | null
  people: DayListPerson[]
}

export interface DayList {
  date: string
  timeZone: string
  entries: DayListEntry[]
  /** Only some of the day's bookings fitted (a very busy day). */
  truncated: boolean
}
