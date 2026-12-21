import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { sites } from '@nuxflow/db/schema'
import { buildIcsCalendar, formatEventWhen } from '@nuxflow/canvas/events'
import { useDb } from '../db'
import { loadEmailConfig } from '../email'
import { sendTemplatedEmail } from '../email-template'
import { notifySiteRole } from '../notify'
import { publicPathForItem } from '../seo'
import { requireSiteId } from '../site-context'
import { waitUntil } from '../cf-env'
import { bookingOrigin, passCreditsPerPlace } from '../class-passes'
import { eventPlace, eventTeacherLine } from '../event-resources'
import { rsvpLink, type RsvpRow, rsvpToken } from './shared'
import { eventTimes, isPaidEvent, type RsvpEvent, type RsvpSlot } from './slots'
import { rowFromLink } from './visitor'

// ── Emails ──────────────────────────────────────────────────────────────────

export type RsvpEmail = 'confirm' | 'confirm_pass' | 'confirmed' | 'paid' | 'waitlist' | 'promoted' | 'offer' | 'offer_expired'
  | 'cancelled' | 'date_cancelled' | 'changed' | 'reminder' | 'no_place_refunded'

/** How a booking's money or credits came back, for the wording of the email. */
/** `pass_unusable`: the sessions went back on a pass that has expired or been refunded. */
export type RefundNote = 'card' | 'pass' | 'pass_unusable' | null

function sessionsText(n: number): string {
  return n === 1 ? '1 session' : `${n} sessions`
}

function cancelPolicy(item: RsvpSlot): string {
  if (!isPaidEvent(item) || !item.eventCancelHours) return ''
  const hours = item.eventCancelHours
  const notice = hours % 24 === 0 ? `${hours / 24} ${hours === 24 ? 'day' : 'days'}` : `${hours} ${hours === 1 ? 'hour' : 'hours'}`
  return ` You can cancel for a refund up to ${notice} before it starts.`
}

/** "Add to my calendar" in a booking's emails: that person's date, signed, so it works for members-only events too. */
async function rsvpCalendarLink(event: H3Event, siteId: string, id: string): Promise<string> {
  return `${bookingOrigin(event)}/_nuxflow/rsvp-ics/${encodeURIComponent(id)}?token=${await rsvpToken('ics', siteId, id)}`
}

/**
 * The calendar file behind rsvpCalendarLink(). Null for a bad link. A booking that no longer
 * holds a place gives an empty calendar, so re-importing it doesn't add a date they gave up.
 */
export async function rsvpCalendarFile(event: H3Event, id: string, token: string): Promise<string | null> {
  const found = await rowFromLink(event, 'ics', id, token)
  if (!found) return null
  const { row, item } = found
  const site = await useDb(event).query.sites.findFirst({ where: eq(sites.id, row.siteId), columns: { domain: true } })
  const dateQuery = item.occurrenceDate ? `?date=${item.occurrenceDate}` : ''
  const pageUrl = `${bookingOrigin(event)}${publicPathForItem({ slug: item.slug }, item.locale)}${dateQuery}`
  const booked = (row.status === 'confirmed' || row.status === 'offered' || row.status === 'held') && item.eventStartAt
  return buildIcsCalendar({
    domain: site?.domain ?? 'nuxflow',
    timeZone: item.timeZone,
    events: booked
      ? [{
          id: `booking-${row.id}`,
          title: item.title,
          eventStartAt: item.eventStartAt!,
          eventEndAt: item.eventEndAt,
          eventAllDay: item.eventAllDay,
          eventLocation: eventPlace(item.eventLocation, item.roomName),
          excerpt: eventTeacherLine(item.teacherName),
          url: pageUrl,
          updatedAt: row.updatedAt,
        }]
      : [],
  })
}

export async function sendRsvpEmail(event: H3Event, item: RsvpSlot, row: Pick<RsvpRow, 'id' | 'email' | 'seats'>, kind: RsvpEmail, refund: RefundNote = null): Promise<void> {
  const siteId = requireSiteId(event)
  const when = formatEventWhen(eventTimes(item), item.timeZone, item.locale)
  const origin = bookingOrigin(event)
  const dateQuery = item.occurrenceDate ? `?date=${item.occurrenceDate}` : ''
  const eventUrl = `${origin}${publicPathForItem({ slug: item.slug }, item.locale)}${dateQuery}`
  const details = [when, eventPlace(item.eventLocation, item.roomName), eventTeacherLine(item.teacherName)].filter((d): d is string => Boolean(d)).join(' · ')
  const places = row.seats === 1 ? '1 place' : `${row.seats} places`
  const cancelNote = `Can't make it after all? Use this link to give up your place:${cancelPolicy(item)} `
  const hasPlace = kind === 'confirmed' || kind === 'paid' || kind === 'promoted' || kind === 'waitlist' || kind === 'changed' || kind === 'reminder'
  const cancelUrl = hasPlace ? await rsvpLink(event, 'cancel', siteId, row.id) : ''
  const refundLine = refund === 'card'
    ? ' Your payment has been refunded; it can take a few days to reach your account.'
    : refund === 'pass' ? ' The sessions have gone back on your pass.'
      : refund === 'pass_unusable' ? " The sessions have gone back on your pass, but that pass has expired or ended, so they can't be used. Please get in touch if you'd like to sort something out." : ''
  const view = { label: 'View the event', url: eventUrl }
  // Emails for someone who has a place lead with "Add to my calendar"; the event page stays one click away.
  const hasDate = kind === 'confirmed' || kind === 'paid' || kind === 'promoted' || kind === 'changed' || kind === 'reminder'
  const addToCalendar = hasDate ? { label: 'Add to my calendar', url: await rsvpCalendarLink(event, siteId, row.id) } : null

  const emails: Record<RsvpEmail, { subject: string; heading: string; body: string; action: { label: string; url: string }; footnote?: string }> = {
    confirm: {
      subject: `Confirm your place: ${item.title}`,
      heading: 'Please confirm your place',
      body: `Someone (hopefully you) asked for ${places} at ${item.title}. One more click and it's done.`,
      action: { label: 'Yes, confirm my place', url: await rsvpLink(event, 'confirm', siteId, row.id) },
      footnote: 'If you didn\'t ask for this, ignore this email and nothing will happen.',
    },
    confirm_pass: {
      subject: `Use your pass: ${item.title}`,
      heading: 'Use your class pass?',
      body: `Someone (hopefully you) asked to book ${places} at ${item.title} using a class pass on this address. This will use ${sessionsText(row.seats * passCreditsPerPlace(item))} from your pass.`,
      action: { label: 'Yes, use my pass', url: await rsvpLink(event, 'confirm', siteId, row.id) },
      footnote: 'If you didn\'t ask for this, ignore this email and no sessions will be used.',
    },
    confirmed: {
      subject: `You're going: ${item.title}`,
      heading: 'You\'re on the list',
      body: `We've saved ${places} for you at ${item.title}.`,
      action: view,
      footnote: `${cancelNote}${cancelUrl}`,
    },
    paid: {
      subject: `You're booked: ${item.title}`,
      heading: 'You\'re booked',
      body: `Thanks. We've got ${places} for you at ${item.title}.`,
      action: view,
      footnote: `${cancelNote}${cancelUrl}`,
    },
    waitlist: {
      subject: `You're on the waitlist: ${item.title}`,
      heading: 'You\'re on the waitlist',
      body: `${item.title} is full at the moment. We've added you to the waitlist for ${places}, and we'll email you if a place opens up.`,
      action: view,
      footnote: `Don't want to wait? Use this link to leave the waitlist: ${cancelUrl}`,
    },
    promoted: {
      subject: `A place opened up: ${item.title}`,
      heading: 'You\'re off the waitlist',
      body: `Good news: we now have ${places} for you at ${item.title}. You don't need to do anything.`,
      action: view,
      footnote: `${cancelNote}${cancelUrl}`,
    },
    offer: {
      subject: `A place opened up: ${item.title}`,
      heading: 'A place opened up',
      body: `Good news: we're keeping ${places} for you at ${item.title}. It's yours if you book within the next 24 hours, or before it starts if that's sooner.`,
      action: { label: 'Book my place', url: await rsvpLink(event, 'pay', siteId, row.id) },
      footnote: 'If you don\'t want it, do nothing and it will go to the next person.',
    },
    offer_expired: {
      subject: `Your place has been released: ${item.title}`,
      heading: 'Your place has been released',
      body: `We kept a place for you at ${item.title}, but it wasn't booked in time, so it has gone to the next person.`,
      action: view,
    },
    cancelled: {
      subject: `Your place was cancelled: ${item.title}`,
      heading: 'Your place was cancelled',
      body: `Your place at ${item.title} has been cancelled.${refundLine} If you think this is a mistake, please get in touch.`,
      action: view,
    },
    date_cancelled: {
      subject: `Cancelled: ${item.title}`,
      heading: 'This session has been cancelled',
      body: `We're sorry, ${item.title} won't be going ahead on this date.${refundLine}`,
      action: view,
    },
    changed: {
      subject: `Details changed: ${item.title}`,
      heading: 'The details have changed',
      body: `The time or place of ${item.title} has changed. The latest details are below.`,
      action: view,
      footnote: `${cancelNote}${cancelUrl}`,
    },
    reminder: {
      subject: `Reminder: ${item.title}`,
      heading: 'See you soon',
      body: `This is a reminder that you have ${places} at ${item.title}.`,
      action: view,
      footnote: `${cancelNote}${cancelUrl}`,
    },
    no_place_refunded: {
      subject: `We've refunded you: ${item.title}`,
      heading: 'We couldn\'t keep your place',
      body: `We received your payment for ${item.title}, but the place was no longer available, so we've refunded you in full. It can take a few days to reach your account.`,
      action: view,
    },
  }
  const email = emails[kind]
  await sendTemplatedEmail(event, {
    to: row.email,
    subject: email.subject,
    category: 'event_rsvp',
    template: {
      preheader: details,
      heading: email.heading,
      paragraphs: [email.body, ...(details ? [details] : [])],
      action: addToCalendar ?? email.action,
      ...(addToCalendar ? { secondaryLink: email.action } : {}),
      footnote: email.footnote,
    },
  })
}

export async function canSendRsvpEmail(event: H3Event): Promise<boolean> {
  const { emailProvider } = await loadEmailConfig(event)
  return Boolean(emailProvider) && emailProvider !== 'console'
}

export function notifyTeam(event: H3Event, item: RsvpEvent, title: string, body: string): void {
  waitUntil(event, notifySiteRole(event, {
    siteId: requireSiteId(event),
    minRole: 'editor',
    type: 'event.rsvp',
    title,
    body,
    pushUrl: `/admin/events/${item.id}`,
  }).catch((err) => {
    console.error('[event-rsvp] Team notification failed:', err)
  }))
}
