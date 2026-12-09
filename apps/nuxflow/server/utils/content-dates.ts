import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { contentTypes } from '@nuxflow/db/schema'
import { eventDay, floatingDate, parseStoredDate, type EventRecurrence } from '@nuxflow/canvas/events'
import type { Db } from './db'
import { MAX_REMINDER_HOURS, reminderTiming } from '../../shared/lib/booking-reminders'
import { eventResourceProblem, findRoomClash } from './event-resources'

// The date rules every path that writes content goes through (REST create/update, MCP),
// so an event can't go live with no date or end before it starts, and "scheduled" always
// means there is a date to publish on.

const instant = z.string().datetime({ offset: true, message: 'Expected an ISO 8601 date and time' })

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a date as YYYY-MM-DD')

/** Largest number of places an event can offer. */
export const RSVP_MAX_CAPACITY = 100_000

export const contentDateFields = {
  publishedAt: instant.nullish(),
  scheduledAt: instant.nullish(),
  // Take down on (archived by the publish-scheduled task once it has passed).
  unpublishAt: instant.nullish(),
  eventStartAt: instant.nullish(),
  eventEndAt: instant.nullish(),
  eventLocation: z.string().max(500).nullish(),
  // Rendered as a link and written to calendar files, so never a javascript: address.
  eventUrl: z.string().max(2048).regex(/^https?:\/\/\S+$/i, 'The event link must start with https://').nullish(),
  eventAllDay: z.boolean().nullish(),
  eventRsvpEnabled: z.boolean().nullish(),
  eventRsvpCapacity: z.number().int().min(1).max(RSVP_MAX_CAPACITY).nullish(),
  eventRsvpClosesAt: instant.nullish(),
  // Bookings close this many hours before each date (up to 30 days).
  eventRsvpCloseHours: z.number().int().min(0).max(720).nullish(),
  eventStatus: z.enum(['scheduled', 'postponed', 'cancelled']).nullish(),
  eventRecurrence: z.object({
    freq: z.enum(['daily', 'weekly', 'monthly']),
    interval: z.number().int().min(1).max(52),
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    until: day.nullish(),
    skip: z.array(day).max(500).optional(),
  }).nullish(),
  // Up to Stripe's own limit on a single charge, near enough.
  eventPrice: z.number().min(0).max(999_999).nullish(),
  eventCurrency: z.string().regex(/^[a-z]{3}$/i, 'Use a three-letter currency code, such as GBP').transform(c => c.toUpperCase()).nullish(),
  eventCancelHours: z.number().int().min(0).max(8760).nullish(),
  eventPassesAllowed: z.boolean().nullish(),
  // Sessions a class pass pays per place (a longer workshop, say). Null: 1.
  eventPassCredits: z.number().int().min(1).max(100).nullish(),
  // Reminder emails: hours before each date (null first = 24, 0 = none; null second = none).
  eventReminderHours: z.number().int().min(0).max(MAX_REMINDER_HOURS).nullish(),
  eventSecondReminderHours: z.number().int().min(0).max(MAX_REMINDER_HOURS).nullish(),
  // Admin → Teachers and rooms. A room's places cap the event's; two live classes can't
  // share a room at the same time.
  eventTeacherId: z.string().min(1).max(40).nullish(),
  eventRoomId: z.string().min(1).max(40).nullish(),
}

export interface ContentDateValues {
  status?: string | null
  scheduledAt?: string | null
  unpublishAt?: string | null
  /** The homepage (slug `home`) can't be given a take-down date. */
  slug?: string | null
  eventStartAt?: string | null
  eventEndAt?: string | null
  eventAllDay?: boolean | null
  eventRecurrence?: EventRecurrence | null
  eventReminderHours?: number | null
  eventSecondReminderHours?: number | null
  eventStatus?: string | null
  eventTeacherId?: string | null
  eventRoomId?: string | null
}

export interface ContentDateContext {
  /** The stored item on an update, null on a create. */
  existing: (ContentDateValues & { id?: string; typeId: string; sourceItemId?: string | null }) | null
  /** The item's content type, when the caller already has it. */
  typeSlug?: string
  /** A translation takes its dates from its original, so it may have none of its own. */
  sourceItemId?: string | null
  timeZone: string
}

const LIVE_STATUSES = new Set(['published', 'scheduled'])

/** Two stored dates name the same moment (or are both unset), whatever their text form. */
export function sameInstant(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return !a && !b
  return parseStoredDate(a)?.getTime() === parseStoredDate(b)?.getTime()
}

/**
 * Checks a write's dates against what's stored. Returns what's wrong in words the author
 * can act on, or the event dates to store: an all-day event's are normalised to its date
 * at midnight UTC. Rules about going live only apply when the write changes something, so
 * editing an older live event that breaks them isn't refused.
 */
export async function checkContentDates(db: Db, siteId: string, input: ContentDateValues, context: ContentDateContext): Promise<
  { problem: string; dates?: undefined } | { problem?: undefined; dates: Pick<ContentDateValues, 'eventStartAt' | 'eventEndAt'> }
> {
  const { existing, timeZone } = context
  const merged = <K extends keyof ContentDateValues>(key: K): ContentDateValues[K] | undefined =>
    input[key] !== undefined ? input[key] : existing?.[key]

  const status = merged('status')
  const scheduledAt = merged('scheduledAt')
  const allDay = merged('eventAllDay')
  let start = merged('eventStartAt') ?? null
  let end = merged('eventEndAt') ?? null
  const dates: Pick<ContentDateValues, 'eventStartAt' | 'eventEndAt'> = {}

  const touched = input.eventStartAt !== undefined || input.eventEndAt !== undefined || input.eventAllDay !== undefined
  if (touched) {
    if (end && !start) return { problem: 'Add a start date for this event.' }
    if (allDay && start) {
      start = floatingDate(eventDay(start, true, timeZone))
      if (end) end = floatingDate(eventDay(end, true, timeZone))
    }
    const startDate = parseStoredDate(start)
    const endDate = parseStoredDate(end)
    if (startDate && endDate && endDate < startDate) return { problem: 'The event can\'t end before it starts.' }
    dates.eventStartAt = start
    dates.eventEndAt = end
  }

  const recurrence = merged('eventRecurrence')
  if (recurrence) {
    if (!start) return { problem: 'Add a start date for this event before making it repeat.' }
    const first = eventDay(start, allDay, timeZone)
    if (recurrence.until && first && recurrence.until < first) return { problem: 'The last date can\'t be before the first one.' }
  }

  if (input.eventReminderHours !== undefined || input.eventSecondReminderHours !== undefined) {
    const second = merged('eventSecondReminderHours') ?? 0
    if (second > 0 && reminderTiming(merged('eventReminderHours'), second).second === 0) {
      return { problem: 'The second reminder must be closer to the start than the first.' }
    }
  }

  const statusChanged = existing?.status !== status
  if (status === 'scheduled' && !scheduledAt && (statusChanged || existing?.scheduledAt)) {
    return { problem: 'Pick a date and time to schedule this for.' }
  }

  // A take-down date: in the future when it's set or changed, after the publish date, and
  // never on the homepage (taking it down would leave the site with none).
  const unpublishAt = merged('unpublishAt')
  if (unpublishAt && input.unpublishAt !== undefined && !sameInstant(input.unpublishAt, existing?.unpublishAt)) {
    const when = parseStoredDate(unpublishAt)
    if (merged('slug') === 'home') return { problem: "The homepage can't be taken down on a date." }
    if (when && when.getTime() <= Date.now()) return { problem: 'Pick a take-down time in the future.' }
    const publishOn = status === 'scheduled' ? parseStoredDate(scheduledAt) : null
    if (when && publishOn && when <= publishOn) return { problem: 'The take-down time must be after the publish time.' }
  }

  // A teacher or room newly picked must exist here and not be hidden; one already on the
  // event stays even once hidden.
  for (const kind of ['teacher', 'room'] as const) {
    const key = kind === 'teacher' ? 'eventTeacherId' : 'eventRoomId'
    const picked = input[key]
    if (picked && picked !== existing?.[key]) {
      const problem = await eventResourceProblem(db, siteId, kind, picked)
      if (problem) return { problem }
    }
  }

  const roomId = merged('eventRoomId')
  const isTranslation = Boolean(context.sourceItemId ?? existing?.sourceItemId)
  const roomTouched = statusChanged || (['eventRoomId', 'eventStartAt', 'eventEndAt', 'eventAllDay', 'eventRecurrence', 'eventStatus'] as const).some(k => input[k] !== undefined)
  if (roomId && start && roomTouched && !isTranslation && status != null && LIVE_STATUSES.has(status) && merged('eventStatus') !== 'cancelled') {
    const clash = await findRoomClash(db, siteId, {
      id: existing?.id,
      eventRoomId: roomId,
      eventStartAt: start,
      eventEndAt: end,
      eventAllDay: allDay,
      eventRecurrence: merged('eventRecurrence') ?? null,
    }, timeZone)
    if (clash) return { problem: clash }
  }

  const goingLive = status != null && LIVE_STATUSES.has(status)
    && (statusChanged || Boolean(existing?.eventStartAt && !start))
  if (goingLive && !start && !(context.sourceItemId ?? existing?.sourceItemId)) {
    const slug = context.typeSlug ?? (existing
      ? (await db.query.contentTypes.findFirst({
          where: and(eq(contentTypes.id, existing.typeId), eq(contentTypes.siteId, siteId)),
          columns: { slug: true },
        }))?.slug
      : undefined)
    if (slug === 'event') return { problem: 'Add a start date before publishing this event.' }
  }

  return { dates }
}
