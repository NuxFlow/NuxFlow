import type { H3Event } from 'h3'
import { and, asc, count, eq, inArray, isNull, like, ne, or, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { contentItems, eventResources } from '@nuxflow/db/schema'
import { addDays, eventDayRange, formatEventWhen, occurrencesBetween, parseStoredDate, todayIn, zonedToUtc, type EventRecurrence, type EventTimes } from '@nuxflow/canvas/events'
import type { Db } from './db'
import { chunk } from '../../shared/lib/array'
import { useDb } from './db'
import { requireSiteId } from './site-context'
import { bumpCacheVersion } from './cache-version'
import { conflict, notFound, validationError } from './response'
import { EVENT_RESOURCE_LIMITS, type EventResource, type EventResourceKind, type PublicEventResource } from '../../shared/lib/event-resources'

// Teachers and rooms (Admin → Teachers and rooms). An event names one of each in the plain
// columns content_items.event_teacher_id / event_room_id; nothing has an FK to them, so
// deleting one clears those columns here rather than by cascade.

type ResourceRow = typeof eventResources.$inferSelect

/** Every teacher and room, with how many events have each. */
export async function listEventResources(db: Db, siteId: string): Promise<EventResource[]> {
  const [rows, teacherUse, roomUse] = await Promise.all([
    db.query.eventResources.findMany({
      where: eq(eventResources.siteId, siteId),
      orderBy: [asc(eventResources.kind), asc(eventResources.sortOrder), asc(eventResources.name)],
      limit: EVENT_RESOURCE_LIMITS.perSite,
    }),
    db.select({ id: contentItems.eventTeacherId, n: count() }).from(contentItems)
      .where(and(eq(contentItems.siteId, siteId), ne(contentItems.status, 'trashed')))
      .groupBy(contentItems.eventTeacherId),
    db.select({ id: contentItems.eventRoomId, n: count() }).from(contentItems)
      .where(and(eq(contentItems.siteId, siteId), ne(contentItems.status, 'trashed')))
      .groupBy(contentItems.eventRoomId),
  ])
  const used = new Map<string, number>()
  for (const u of [...teacherUse, ...roomUse]) if (u.id) used.set(u.id, (used.get(u.id) ?? 0) + u.n)
  return rows.map(r => ({
    id: r.id,
    kind: r.kind,
    name: r.name,
    description: r.description,
    imageUrl: r.imageUrl,
    capacity: r.capacity,
    sortOrder: r.sortOrder,
    isActive: r.isActive,
    usedBy: used.get(r.id) ?? 0,
  }))
}

export interface EventResourceInput {
  kind: EventResourceKind
  name: string
  description?: string | null
  imageUrl?: string | null
  capacity?: number | null
  sortOrder?: number
  isActive?: boolean
}

/** The public page caches teacher and room names, so a change clears the site's cache. */
async function afterResourceChange(event: H3Event, siteId: string): Promise<void> {
  await bumpCacheVersion(event, siteId).catch(err => console.error('[event-resources] Cache clear failed:', err))
}

async function assertNameFree(db: Db, siteId: string, kind: EventResourceKind, name: string, exceptId?: string): Promise<void> {
  const clash = await db.query.eventResources.findFirst({
    where: and(eq(eventResources.siteId, siteId), eq(eventResources.kind, kind), eq(eventResources.name, name), exceptId ? ne(eventResources.id, exceptId) : undefined),
    columns: { id: true },
  })
  if (clash) throw conflict(`There's already a ${kind} called "${name}".`)
}

export async function createEventResource(event: H3Event, input: EventResourceInput): Promise<ResourceRow> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const name = input.name.trim()
  if (!name) throw validationError('Give it a name.')
  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(eventResources).where(eq(eventResources.siteId, siteId))
  if (n >= EVENT_RESOURCE_LIMITS.perSite) throw conflict(`A site can have up to ${EVENT_RESOURCE_LIMITS.perSite} teachers and rooms.`)
  await assertNameFree(db, siteId, input.kind, name)
  const [row] = await db.insert(eventResources).values({
    id: ulid(),
    siteId,
    kind: input.kind,
    name,
    description: input.description?.trim() || null,
    imageUrl: input.imageUrl || null,
    capacity: input.kind === 'room' ? input.capacity ?? null : null,
    sortOrder: input.sortOrder ?? 0,
    isActive: input.isActive ?? true,
  }).returning()
  return row!
}

export async function updateEventResource(event: H3Event, id: string, input: Partial<Omit<EventResourceInput, 'kind'>>): Promise<{ before: ResourceRow; after: ResourceRow }> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const before = await db.query.eventResources.findFirst({ where: and(eq(eventResources.id, id), eq(eventResources.siteId, siteId)) })
  if (!before) throw notFound('That teacher or room was not found.')
  const name = input.name !== undefined ? input.name.trim() : before.name
  if (!name) throw validationError('Give it a name.')
  if (name !== before.name) await assertNameFree(db, siteId, before.kind, name, id)
  const [after] = await db.update(eventResources).set({
    name,
    ...(input.description !== undefined ? { description: input.description?.trim() || null } : {}),
    ...(input.imageUrl !== undefined ? { imageUrl: input.imageUrl || null } : {}),
    ...(input.capacity !== undefined && before.kind === 'room' ? { capacity: input.capacity } : {}),
    ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
    ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
    updatedAt: new Date().toISOString(),
  }).where(and(eq(eventResources.id, id), eq(eventResources.siteId, siteId))).returning()
  await afterResourceChange(event, siteId)
  return { before, after: after! }
}

/** Deletes it and takes it off every event that had it. Bookings are untouched. */
export async function deleteEventResource(event: H3Event, id: string): Promise<ResourceRow> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const row = await db.query.eventResources.findFirst({ where: and(eq(eventResources.id, id), eq(eventResources.siteId, siteId)) })
  if (!row) throw notFound('That teacher or room was not found.')
  const column = row.kind === 'teacher' ? contentItems.eventTeacherId : contentItems.eventRoomId
  await db.batch([
    db.update(contentItems).set(row.kind === 'teacher' ? { eventTeacherId: null } : { eventRoomId: null })
      .where(and(eq(contentItems.siteId, siteId), eq(column, id))),
    db.delete(eventResources).where(and(eq(eventResources.id, id), eq(eventResources.siteId, siteId))),
  ])
  await afterResourceChange(event, siteId)
  return row
}

/** Teachers and rooms by id, for showing on events. */
export async function eventResourcesById(db: Db, siteId: string, ids: Array<string | null | undefined>): Promise<Map<string, ResourceRow>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))]
  if (!wanted.length) return new Map()
  const rows: ResourceRow[] = []
  // A page of events names few; the chunk keeps a long feed under D1's 100 bound values.
  for (let i = 0; i < wanted.length; i += 90) {
    rows.push(...await db.query.eventResources.findMany({ where: and(eq(eventResources.siteId, siteId), inArray(eventResources.id, wanted.slice(i, i + 90))) }))
  }
  return new Map(rows.map(r => [r.id, r]))
}

export function toPublicEventResource(row: ResourceRow | undefined | null): PublicEventResource | null {
  return row ? { id: row.id, name: row.name, description: row.description, imageUrl: row.imageUrl } : null
}

/** A newly chosen teacher or room must be this site's, of that kind, and not hidden. */
export async function eventResourceProblem(db: Db, siteId: string, kind: EventResourceKind, id: string): Promise<string | null> {
  const row = await db.query.eventResources.findFirst({
    where: and(eq(eventResources.id, id), eq(eventResources.siteId, siteId), eq(eventResources.kind, kind)),
    columns: { isActive: true },
  })
  if (!row) return kind === 'teacher' ? 'That teacher was not found.' : 'That room was not found.'
  if (!row.isActive) return kind === 'teacher' ? 'That teacher is hidden, so it can\'t be picked.' : 'That room is hidden, so it can\'t be picked.'
  return null
}

// ── Room clashes ────────────────────────────────────────────────────────────

/** How far ahead two classes are compared. A series is checked date by date. */
export const ROOM_CLASH_DAYS = 365

interface ClashCandidate extends EventTimes {
  eventRecurrence?: EventRecurrence | null
}

/** Each time an event uses a room from `from` to `to` (site dates), as [start, end) in ms. A changed date can name its own room. */
export function eventSpans(item: ClashCandidate & { eventRoomId?: string | null }, timeZone: string, from: string, to: string): Array<{ start: number, end: number, startAt: string, endAt: string | null, roomId: string | null }> {
  const dates = item.eventRecurrence
    ? occurrencesBetween(item, item.eventRecurrence, timeZone, from, to, 800).map(o => ({
        eventStartAt: o.startAt,
        eventEndAt: o.endAt,
        roomId: o.change && o.change.roomId !== undefined ? o.change.roomId : item.eventRoomId ?? null,
      }))
    : [{ eventStartAt: item.eventStartAt, eventEndAt: item.eventEndAt ?? null, roomId: item.eventRoomId ?? null }]
  const out: Array<{ start: number, end: number, startAt: string, endAt: string | null, roomId: string | null }> = []
  for (const d of dates) {
    let start: number | null
    let end: number | null
    if (item.eventAllDay) {
      const range = eventDayRange({ ...d, eventAllDay: true }, timeZone)
      if (!range) continue
      start = parseStoredDate(zonedToUtc(`${range.first}T00:00`, timeZone))?.getTime() ?? null
      end = parseStoredDate(zonedToUtc(`${addDays(range.last, 1)}T00:00`, timeZone))?.getTime() ?? null
    }
    else {
      start = parseStoredDate(d.eventStartAt)?.getTime() ?? null
      // No end time: count it as an hour, so two classes at the same time still clash.
      end = parseStoredDate(d.eventEndAt)?.getTime() ?? (start == null ? null : start + 3_600_000)
    }
    if (start == null || end == null) continue
    out.push({ start, end: Math.max(end, start + 1), startAt: d.eventStartAt, endAt: d.eventEndAt ?? null, roomId: d.roomId })
  }
  return out
}

/** The rooms an event uses on any date: its own, and any a changed date names. */
export function roomsOf(item: { eventRoomId?: string | null, eventRecurrence?: EventRecurrence | null }): string[] {
  const rooms = new Set<string>()
  if (item.eventRoomId) rooms.add(item.eventRoomId)
  for (const change of Object.values(item.eventRecurrence?.overrides ?? {})) if (change.roomId) rooms.add(change.roomId)
  return [...rooms]
}

/**
 * Another live class in the same room at an overlapping time, within the next
 * ROOM_CLASH_DAYS, or null. Cancelled events, translations and drafts don't hold a room.
 */
export async function findRoomClash(db: Db, siteId: string, item: ClashCandidate & { id?: string, eventRoomId?: string | null }, timeZone: string, now: Date = new Date()): Promise<string | null> {
  const rooms = roomsOf(item)
  if (!rooms.length) return null
  const from = addDays(todayIn(timeZone, now), -1)
  const to = addDays(from, ROOM_CLASH_DAYS)
  const nowMs = now.getTime()
  const mine = eventSpans(item, timeZone, from, to).filter(s => s.roomId && s.end > nowMs)
  if (!mine.length) return null
  // Two bound values a room: a few dozen per query keeps it under D1's 100.
  const others = (await Promise.all(chunk(rooms, 40).map(group => db.query.contentItems.findMany({
    where: and(
      eq(contentItems.siteId, siteId),
      // Its own room, or a changed date of a series naming one (ids are ULIDs, checked
      // before this runs, so a plain text match on the stored rule can't hit anything else).
      or(
        inArray(contentItems.eventRoomId, group),
        ...group.map(room => like(sql`${contentItems.eventRecurrence}`, `%"roomId":"${room}"%`)),
      ),
      inArray(contentItems.status, ['published', 'scheduled']),
      isNull(contentItems.sourceItemId),
      or(isNull(contentItems.eventStatus), ne(contentItems.eventStatus, 'cancelled')),
      item.id ? ne(contentItems.id, item.id) : undefined,
    ),
    columns: { id: true, title: true, eventStartAt: true, eventEndAt: true, eventAllDay: true, eventRecurrence: true, eventRoomId: true },
    limit: 500,
  })))).flat()
  for (const other of new Map(others.map(o => [o.id, o])).values()) {
    if (!other.eventStartAt) continue
    const theirs = eventSpans({ ...other, eventStartAt: other.eventStartAt }, timeZone, from, to)
    for (const a of mine) {
      const b = theirs.find(t => t.roomId === a.roomId && t.start < a.end && a.start < t.end)
      if (b) {
        const when = formatEventWhen({ eventStartAt: b.startAt, eventEndAt: b.endAt, eventAllDay: other.eventAllDay }, timeZone)
        return `The room is already booked for "${other.title}" then (${when}). Pick another room or time.`
      }
    }
  }
  return null
}

// ── Showing them ────────────────────────────────────────────────────────────

/** Where it is, for emails and calendar files: the room, then the address. */
export function eventPlace(location: string | null | undefined, roomName: string | null | undefined): string | null {
  const parts = [roomName?.trim(), location?.trim()].filter((p): p is string => Boolean(p))
  return parts.length ? parts.join(', ') : null
}

/** "With Anna Lee", or null. */
export function eventTeacherLine(teacherName: string | null | undefined): string | null {
  return teacherName?.trim() ? `With ${teacherName.trim()}` : null
}

/** For a list of events: each one's teacher and room names, looked up in one go. */
export async function resourceNamesFor(db: Db, siteId: string, rows: Array<{ eventTeacherId?: string | null; eventRoomId?: string | null }>): Promise<(row: { eventTeacherId?: string | null; eventRoomId?: string | null }) => { teacherName: string | null; roomName: string | null }> {
  const byId = await eventResourcesById(db, siteId, rows.flatMap(r => [r.eventTeacherId, r.eventRoomId]))
  return row => ({
    teacherName: row.eventTeacherId ? byId.get(row.eventTeacherId)?.name ?? null : null,
    roomName: row.eventRoomId ? byId.get(row.eventRoomId)?.name ?? null : null,
  })
}
