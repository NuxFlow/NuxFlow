import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { contentItems, sites } from '@nuxflow/db/schema'
import { useDb } from '../db'
import { sendTemplatedEmail } from '../email-template'
import { publicPathForItem } from '../seo'
import { bookingOrigin } from '../class-passes'
import { parseService, type AppointmentFollowUp } from '../../../shared/lib/appointments'
import { whenText } from './diary'
import { findAppointmentBlock } from './service'
import { appointmentIcsLink, appointmentLink, followUpUnsubscribeLink, type AppointmentRow } from './shared'

// ── Emails ──────────────────────────────────────────────────────────────────

type AppointmentEmail = 'confirm' | 'requested' | 'booked' | 'declined' | 'request_expired' | 'cancelled' | 'cancelled_by_you' | 'reminder' | 'no_slot_refunded' | 'follow_up'

export interface EmailPlace {
  timeZone: string
  locale: string
  slug: string
  /** From the service's block as it is now, so a changed address reaches later emails. */
  location: string
  joinLink: string | null
}

export async function placeFor(event: H3Event, row: Pick<AppointmentRow, 'siteId' | 'contentItemId' | 'blockId'>): Promise<EmailPlace> {
  const db = useDb(event)
  const [site, item] = await Promise.all([
    db.query.sites.findFirst({ where: eq(sites.id, row.siteId), columns: { timezone: true, locale: true } }),
    db.query.contentItems.findFirst({ where: and(eq(contentItems.id, row.contentItemId), eq(contentItems.siteId, row.siteId)), columns: { slug: true, locale: true, content: true } }),
  ])
  const block = item ? findAppointmentBlock(item.content, row.blockId) : null
  const service = block ? parseService(block.props) : null
  return {
    timeZone: site?.timezone || 'UTC',
    locale: item?.locale || site?.locale || 'en',
    slug: item?.slug ?? '',
    location: service?.location ?? '',
    joinLink: service?.joinLink ?? null,
  }
}

export async function sendAppointmentEmail(event: H3Event, row: AppointmentRow, kind: AppointmentEmail, place?: EmailPlace, refunded = false, followUp?: AppointmentFollowUp, message = ''): Promise<void> {
  const where = place ?? await placeFor(event, row)
  const siteId = row.siteId
  // An online service booked from another time zone: their own time too, so nobody does sums.
  const theirs = row.visitorTimeZone && row.visitorTimeZone !== where.timeZone ? whenText(row, row.visitorTimeZone, where.locale) : ''
  const when = `${whenText(row, where.timeZone, where.locale)}${theirs ? ` (${theirs} your time)` : ''}`
  const origin = bookingOrigin(event)
  const pageUrl = where.slug ? `${origin}${publicPathForItem({ slug: where.slug }, where.locale)}` : origin
  const view = { label: 'View the details', url: pageUrl }
  const booked = kind === 'booked' || kind === 'reminder'
  const cancelUrl = booked || kind === 'requested' ? await appointmentLink(event, 'cancel', siteId, row.id) : ''
  // The thank-you is marketing in UK law (it asks them back), so every one can be stopped.
  const stopLine = kind === 'follow_up' ? `Don't want these emails? Stop them here: ${await appointmentLink(event, 'stop-follow-up', siteId, row.id)}` : ''
  const oneClickUrl = kind === 'follow_up' ? await followUpUnsubscribeLink(event, siteId, row.id) : ''
  const icsUrl = booked ? await appointmentIcsLink(event, siteId, row.id) : ''
  const policy = row.paymentStatus === 'paid'
    ? row.cancelHours ? ` Cancel at least ${row.cancelHours % 24 === 0 ? `${row.cancelHours / 24} ${row.cancelHours === 24 ? 'day' : 'days'}` : `${row.cancelHours} hours`} before for a refund.` : ' Cancel any time before it starts for a refund.'
    : ''
  const refundLine = refunded ? ' Your payment has been refunded; it can take a few days to reach your account.' : ''
  const paidLine = row.paymentStatus === 'paid' ? ' If we can\'t do it, your payment will be refunded in full.' : ''

  const emails: Record<AppointmentEmail, { subject: string; heading: string; body: string; action: { label: string; url: string }; footnote?: string }> = {
    confirm: {
      subject: `Confirm your appointment: ${row.serviceName}`,
      heading: 'Please confirm your appointment',
      body: `Someone (hopefully you) asked to book ${row.serviceName}. One more click and it's done. We're keeping the time for you for the next 15 minutes.`,
      action: { label: 'Yes, confirm my appointment', url: await appointmentLink(event, 'confirm', siteId, row.id) },
      footnote: 'If you didn\'t ask for this, ignore this email and nothing will happen.',
    },
    requested: {
      subject: `Request received: ${row.serviceName}`,
      heading: 'We\'ve got your request',
      body: `Thank you for asking to book ${row.serviceName}. We'll check it and email you as soon as it's confirmed. The time is kept for you meanwhile.${paidLine}`,
      action: view,
      footnote: `Changed your mind? Withdraw your request here: ${cancelUrl}`,
    },
    declined: {
      subject: `Not available: ${row.serviceName}`,
      heading: 'Sorry, we can\'t do that time',
      body: `We're sorry, we can't accept your request for ${row.serviceName}.${refundLine} Please choose another time, or get in touch.`,
      action: { label: 'Choose another time', url: pageUrl },
    },
    request_expired: {
      subject: `Not confirmed: ${row.serviceName}`,
      heading: 'We couldn\'t confirm your request',
      body: `We're sorry, your request for ${row.serviceName} wasn't confirmed in time, so it has been cancelled.${refundLine} Please choose another time, or get in touch.`,
      action: { label: 'Choose another time', url: pageUrl },
    },
    booked: {
      subject: `Booked: ${row.serviceName}`,
      heading: 'You\'re booked',
      body: `Your appointment for ${row.serviceName} is booked.`,
      action: { label: 'Add to my calendar', url: icsUrl },
      footnote: `Can't make it? Cancel here:${policy} ${cancelUrl}`,
    },
    reminder: {
      subject: `Reminder: ${row.serviceName}`,
      heading: 'See you soon',
      body: `This is a reminder of your appointment for ${row.serviceName}.`,
      action: { label: 'Add to my calendar', url: icsUrl },
      footnote: `Can't make it? Cancel here:${policy} ${cancelUrl}`,
    },
    cancelled: {
      subject: `Cancelled: ${row.serviceName}`,
      heading: 'Your appointment was cancelled',
      body: `We're sorry, your appointment for ${row.serviceName} has been cancelled.${refundLine} Please get in touch if you'd like to book another time.`,
      action: view,
    },
    cancelled_by_you: {
      subject: row.status === 'requested' ? `Request withdrawn: ${row.serviceName}` : `Cancelled: ${row.serviceName}`,
      heading: row.status === 'requested' ? 'Your request is withdrawn' : 'Your appointment is cancelled',
      body: row.status === 'requested'
        ? `As you asked, your request for ${row.serviceName} has been withdrawn.${refundLine}`
        : `As you asked, your appointment for ${row.serviceName} has been cancelled.${refundLine}`,
      action: view,
    },
    follow_up: {
      subject: `Thank you: ${row.serviceName}`,
      heading: 'Thanks for coming',
      body: followUp?.message || `Thank you for your appointment for ${row.serviceName}. We hope it went well.`,
      action: followUp?.reviewUrl ? { label: 'Leave a review', url: followUp.reviewUrl } : { label: 'Book again', url: pageUrl },
      footnote: followUp?.reviewUrl ? `Would you like to come again? Book here: ${pageUrl} · ${stopLine}` : stopLine,
    },
    no_slot_refunded: {
      subject: `We've refunded you: ${row.serviceName}`,
      heading: 'We couldn\'t keep that time',
      body: `We received your payment for ${row.serviceName}, but the time was no longer free, so we've refunded you in full. It can take a few days to reach your account. Please book another time.`,
      action: view,
    },
  }
  const email = emails[kind]
  await sendTemplatedEmail(event, {
    to: row.email,
    subject: email.subject,
    category: 'appointment',
    // https only: Cloudflare Email refuses the whole message otherwise (local development).
    ...(oneClickUrl.startsWith('https://') ? { headers: { 'List-Unsubscribe': `<${oneClickUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}),
    template: {
      preheader: kind === 'follow_up' ? email.heading : when,
      heading: email.heading,
      // A thank-you is about what's done: no time or place to repeat.
      paragraphs: kind === 'follow_up' ? email.body.split(/\n{2,}/).map(p => p.trim()).filter(Boolean) : [
        email.body,
        // The business's own words when declining, kept apart from ours.
        ...(message ? [`Their message: ${message}`] : []),
        when,
        ...(where.location && kind !== 'no_slot_refunded' ? [`Where: ${where.location}`] : []),
        // Only once the time is theirs: a link sent with the confirm email could be passed on.
        ...(where.joinLink && booked ? [`Join online: ${where.joinLink}`] : []),
      ],
      action: email.action,
      footnote: email.footnote,
    },
  })
}
