import type { H3Event } from 'h3'
import { and, asc, desc, eq, gte, inArray } from 'drizzle-orm'
import { classPassHoldings, eventRsvps } from '@nuxflow/db/schema'
import { formatEventWhen } from '@nuxflow/canvas/events'
import { useDb } from '../db'
import { sendTemplatedEmail } from '../email-template'
import { normalizeEmail } from '../mailing-list'
import { requireSiteId } from '../site-context'
import { bookingAccessLink, creditsLeft, passOnlyFor, termNamesById } from '../class-passes'
import { listAppointmentsFor } from '../appointments/reminders'
import { customerOrderList } from '../shop-checkout'
import { eventPlace } from '../event-resources'
import type { MyBookings } from '../../../shared/lib/booking-types'
import { rsvpLink } from './shared'
import { eventTimes, getRsvpEvent, type RsvpEvent, slotForRow } from './slots'

// ── A visitor's own list ────────────────────────────────────────────────────

/** What's on someone's list, for /booking/my. Only reached through a signed link. */
export async function listBookingsFor(event: H3Event, email: string): Promise<MyBookings> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const address = normalizeEmail(email)
  const since = new Date(Date.now() - 86_400_000).toISOString()
  const [rows, holdings, appointments, bought] = await Promise.all([
    db.query.eventRsvps.findMany({
      where: and(
        eq(eventRsvps.siteId, siteId),
        eq(eventRsvps.email, address),
        inArray(eventRsvps.status, ['confirmed', 'waitlist', 'offered', 'held']),
        gte(eventRsvps.startsAt, since),
      ),
      orderBy: [asc(eventRsvps.startsAt)],
      limit: 100,
    }),
    db.query.classPassHoldings.findMany({
      where: and(eq(classPassHoldings.siteId, siteId), eq(classPassHoldings.email, address)),
      orderBy: [desc(classPassHoldings.createdAt)],
      limit: 50,
    }),
    listAppointmentsFor(event, address),
    customerOrderList(event, address),
  ])

  const termNames = await termNamesById(db, siteId, holdings.flatMap(h => h.allowedTermIds ?? []))
  const seriesById = new Map<string, RsvpEvent | null>()
  const bookings = []
  for (const row of rows) {
    if (!seriesById.has(row.contentItemId)) seriesById.set(row.contentItemId, await getRsvpEvent(db, siteId, row.contentItemId))
    const series = seriesById.get(row.contentItemId)
    if (!series) continue
    const slot = slotForRow(series, row)
    bookings.push({
      id: row.id,
      seats: row.seats,
      status: row.status,
      title: slot.title,
      when: formatEventWhen(eventTimes(slot), slot.timeZone, slot.locale),
      location: eventPlace(slot.eventLocation, slot.roomName),
      cancelUrl: await rsvpLink(event, 'cancel', siteId, row.id),
      payUrl: row.status === 'offered' ? await rsvpLink(event, 'pay', siteId, row.id) : null,
    })
  }
  return {
    bookings,
    appointments,
    orders: bought,
    passes: holdings.map(h => ({
      id: h.id,
      name: h.passName,
      creditsLeft: h.status === 'active' ? creditsLeft(h) : 0,
      creditsTotal: h.creditsTotal,
      expiresAt: h.expiresAt,
      status: h.status,
      onlyFor: passOnlyFor(h.allowedTermIds, termNames),
    })),
  }
}

/** Sends someone a link to their list, if they have anything on it. */
export async function sendBookingAccessEmail(event: H3Event, email: string): Promise<void> {
  const { bookings, passes, appointments, orders: bought } = await listBookingsFor(event, email)
  if (bookings.length === 0 && passes.length === 0 && appointments.length === 0 && bought.length === 0) return
  await sendTemplatedEmail(event, {
    to: normalizeEmail(email),
    subject: 'Your orders and bookings',
    category: 'event_rsvp',
    template: {
      heading: 'Your orders and bookings',
      paragraphs: ['Here\'s the link you asked for. It works for 7 days.'],
      action: { label: 'See my orders and bookings', url: await bookingAccessLink(event, email) },
      footnote: 'If you didn\'t ask for this, you can ignore this email.',
    },
  })
}
