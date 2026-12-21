import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { eventRsvps } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { writeAuditLog } from '../../../utils/audit'
import { created } from '../../../utils/response'
import { purgeContentCache } from '../../../utils/edge-cache'
import { addRsvpByOrganiser, cancelEventDate } from '../../../utils/event-rsvp/organiser'
import { getRsvpEvent, slotOf } from '../../../utils/event-rsvp/slots'
import { sendTemplatedEmail } from '../../../utils/email-template'
import { siteNotificationEmail } from '../../../utils/notify'
import { rateLimit } from '../../../utils/rate-limit'
import { chunk } from '../../../../shared/lib/array'

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()

const bodySchema = z.discriminatedUnion('action', [
  // Adds someone to the list by hand, e.g. a booking taken over the phone.
  z.object({
    action: z.literal('add').default('add'),
    event: z.string().min(1).max(64),
    // Which date of a repeating event.
    date,
    name: z.string().trim().min(1).max(100),
    email: z.string().trim().max(254).email(),
    seats: z.number().int().min(1).max(1000).default(1),
    // Send them the usual "you're on the list" email (off unless ticked).
    sendEmail: z.boolean().optional(),
  }),
  // Calls off a date: everyone booked gets their money or credits back and an email. A
  // repeating event carries on without that date.
  z.object({
    action: z.literal('cancel-date'),
    event: z.string().min(1).max(64),
    date,
  }),
  // Emails everyone booked on this event (or on one occurrence date of a repeating event).
  z.object({
    action: z.literal('email-attendees'),
    event: z.string().min(1).max(64),
    date,
    subject: z.string().trim().min(1).max(200),
    message: z.string().trim().min(1).max(10_000),
    includeWaitlist: z.boolean().optional(),
  }),
])

const EMAIL_BATCH = 10

// One address rather than two: the route count is what tips `nuxt typecheck` over its depth
// limit (see CLAUDE.md, Events system).
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const body = await parseBody(event, bodySchema)

  const item = await getRsvpEvent(db, siteId, body.event)
  if (!item) notFound('This event was not found.')

  if (body.action === 'cancel-date') {
    if (item.eventRecurrence && !body.date) validationError('Please choose a date.')
    const result = await cancelEventDate(event, item, item.eventRecurrence ? body.date! : '')
    await purgeContentCache(event, { published: true, slugs: [item.slug] })
    await writeAuditLog(event, userId, { action: 'update', resource: 'event_rsvp', resourceId: item.id, after: { cancelledDate: body.date ?? 'event', ...result } })
    return result
  }

  if (body.action === 'email-attendees') {
    await rateLimit(event, { limit: 10, windowMs: 60 * 60_000, keyPrefix: 'event-email-attendees' })
    const statuses: ('confirmed' | 'waitlist')[] = body.includeWaitlist ? ['confirmed', 'waitlist'] : ['confirmed']
    const rows = await db.select({ email: eventRsvps.email })
      .from(eventRsvps)
      .where(and(
        eq(eventRsvps.siteId, siteId),
        eq(eventRsvps.contentItemId, item.id),
        inArray(eventRsvps.status, statuses),
        body.date ? eq(eventRsvps.occurrenceDate, body.date) : undefined,
        // A series with no date chosen: the people booked on a date still to come, not
        // everyone who ever came to one. A one-off has one date, past or not.
        item.eventRecurrence && !body.date ? sql`datetime(${eventRsvps.startsAt}) > datetime('now')` : undefined,
      ))
    const recipients = [...new Set(rows.map(r => r.email.trim().toLowerCase()).filter(Boolean))]
    const replyTo = await siteNotificationEmail(event, siteId) || undefined
    const paragraphs = body.message.split(/\r?\n[ \t]*\r?\n/).map(p => p.trim()).filter(Boolean)

    // A few at a time rather than one by one, so a big list doesn't run the request long.
    let sent = 0
    let failed = 0
    for (const batch of chunk(recipients, EMAIL_BATCH)) {
      const results = await Promise.allSettled(batch.map(to => sendTemplatedEmail(event, {
        to,
        subject: body.subject,
        category: 'event_rsvp',
        ...(replyTo ? { replyTo } : {}),
        template: {
          heading: body.subject,
          paragraphs,
          footnote: `Sent regarding ${item.title}${body.date ? ` (${body.date})` : ''}.`,
        },
      })))
      for (const r of results) {
        if (r.status === 'fulfilled') sent++
        else {
          console.error('[rsvps] Attendee email failed:', r.reason)
          failed++
        }
      }
    }

    await writeAuditLog(event, userId, {
      action: 'email',
      resource: 'event_rsvp',
      resourceId: item.id,
      after: { date: body.date ?? 'all', subject: body.subject, total: recipients.length, sent, failed },
    })
    return { total: recipients.length, sent, failed }
  }

  const slot = slotOf(item, body.date)
  if (!slot) validationError('Please choose a date.')
  const id = await addRsvpByOrganiser(event, slot, { name: body.name, email: body.email, seats: body.seats, sendEmail: body.sendEmail })
  await writeAuditLog(event, userId, { action: 'create', resource: 'event_rsvp', resourceId: id, after: { contentItemId: item.id, date: body.date, seats: body.seats, emailed: Boolean(body.sendEmail) } })
  return created(event, { id })
})
