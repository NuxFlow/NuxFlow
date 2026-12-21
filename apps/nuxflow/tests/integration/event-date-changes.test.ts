/**
 * Changing one date of a repeating event (`eventRecurrence.overrides`): its times, place,
 * teacher and room reach bookings, emails, the events API and calendar files; the save is
 * checked (a real date of the series, an end after the start, room clashes); backups carry
 * it with teachers and rooms by name.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { addDays, todayIn } from '@nuxflow/canvas/events'
import { contentItems, eventResources, eventRsvps } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'

const { mockSend } = vi.hoisted(() => ({ mockSend: vi.fn().mockResolvedValue({ messageId: 'm-1' }) }))

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
vi.mock('../../server/utils/edge-cache', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  purgeContentCache: vi.fn().mockResolvedValue(undefined),
  withEdgeCache: (_e: unknown, _ttl: number, build: () => unknown) => build(),
}))
vi.mock('../../server/utils/content-after-write', () => ({
  afterContentWrite: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../../server/utils/email', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendEmailWithConfig: mockSend,
}))

const { default: patchHandler } = await import('../../server/api/v1/content/[id].patch')
const { default: eventsHandler } = await import('../../server/api/public/events.get')
const { default: feedHandler } = await import('../../server/routes/events.ics')
const { getRsvpEvent, slotOf } = await import('../../server/utils/event-rsvp/slots')
const { reconcileBookings } = await import('../../server/utils/event-rsvp/organiser')
const { buildBackup, applyBackup } = await import('../../server/utils/backup')

const SITE = 'site-datechange-01'
const TARGET = 'site-datechange-02'
let editorId: string
let eventType: string
let seq = 0
type Handler = (e: H3Event) => Promise<unknown>
const db = () => getCurrentTestDb()

const as = (extra: Parameters<typeof createMockEvent>[0] = {}) =>
  createMockEvent({ siteId: SITE, session: { user: { id: editorId, name: 'X', email: 'editor@dc.test' } }, ...extra }) as unknown as H3Event
const patch = (id: string, body: Record<string, unknown>) => (patchHandler as Handler)(as({ params: { id }, body }))
const row = (id: string) => db().query.contentItems.findFirst({ where: eq(contentItems.id, id) })
const day = (n: number) => addDays(todayIn('UTC'), n)
const at = (n: number, time: string) => `${day(n)}T${time}:00.000Z`

async function addResource(kind: 'teacher' | 'room', name: string, siteId = SITE) {
  const id = `res-${++seq}`
  await db().insert(eventResources).values({ id, siteId, kind, name })
  return id
}

/** Weekly on the first date's weekday, from a week out, 10:00–11:00 UTC. */
async function seedSeries(overrides: Partial<typeof contentItems.$inferInsert> = {}) {
  return seedContentItem(db(), SITE, eventType, {
    title: `Series ${++seq}`,
    slug: `series-${seq}`,
    status: 'published',
    visibility: 'public',
    eventStartAt: at(7, '10:00'),
    eventEndAt: at(7, '11:00'),
    eventLocation: 'Main hall',
    eventRsvpEnabled: true,
    eventRecurrence: { freq: 'daily', interval: 7 },
    ...overrides,
  })
}

beforeAll(async () => {
  await initTestDb()
  await seedSite(db(), { id: SITE, domain: 'dc.localhost', timezone: 'UTC' })
  await seedSite(db(), { id: TARGET, domain: 'dc-target.localhost', timezone: 'UTC' })
  editorId = await seedUser(db(), { email: 'editor@dc.test' })
  await seedRole(db(), editorId, SITE, 'editor')
  eventType = await seedContentType(db(), SITE, { slug: 'event', name: 'Events', singularName: 'Event' })
  await seedContentType(db(), TARGET, { slug: 'event', name: 'Events', singularName: 'Event' })
})
afterAll(teardownTestDb)
beforeEach(() => {
  mockSend.mockClear()
})

describe('saving a changed date', () => {
  it('keeps it, and that date takes its new time, place and teacher', async () => {
    const teacher = await addResource('teacher', 'Cover teacher')
    const id = await seedSeries()
    await patch(id, { eventRecurrence: { freq: 'daily', interval: 7, overrides: { [day(14)]: { startTime: '18:00', location: 'Garden', teacherId: teacher } } } })
    expect((await row(id))?.eventRecurrence?.overrides?.[day(14)]).toMatchObject({ startTime: '18:00', location: 'Garden' })

    const series = (await getRsvpEvent(db(), SITE, id))!
    const changed = slotOf(series, day(14))!
    // A new start without a new end keeps the hour's length.
    expect(changed).toMatchObject({ eventStartAt: at(14, '18:00'), eventEndAt: at(14, '19:00'), eventLocation: 'Garden', teacherName: 'Cover teacher' })
    expect(slotOf(series, day(21))).toMatchObject({ eventStartAt: at(21, '10:00'), eventLocation: 'Main hall' })
  })

  it('refuses a date that isn\'t in the series, and an end before the start', async () => {
    const id = await seedSeries()
    await expect(patch(id, { eventRecurrence: { freq: 'daily', interval: 7, overrides: { [day(15)]: { location: 'Nope' } } } }))
      .rejects.toMatchObject({ statusCode: 422 })
    await expect(patch(id, { eventRecurrence: { freq: 'daily', interval: 7, overrides: { [day(14)]: { startTime: '12:00', endTime: '11:00' } } } }))
      .rejects.toMatchObject({ statusCode: 422 })
  })

  it('refuses times on an all-day series', async () => {
    const id = await seedSeries({ eventAllDay: true, eventStartAt: `${day(7)}T00:00:00.000Z`, eventEndAt: `${day(7)}T00:00:00.000Z` })
    await expect(patch(id, { eventRecurrence: { freq: 'daily', interval: 7, overrides: { [day(14)]: { startTime: '09:00' } } } }))
      .rejects.toMatchObject({ statusCode: 422 })
  })

  it('refuses a changed date that clashes with another class in the room', async () => {
    const room = await addResource('room', 'Busy studio')
    await seedContentItem(db(), SITE, eventType, {
      title: 'Evening class', slug: `evening-${++seq}`, status: 'published', visibility: 'public',
      eventStartAt: at(14, '18:00'), eventEndAt: at(14, '19:00'), eventRoomId: room,
    })
    const id = await seedSeries()
    // Moving that date's time into the room's busy hour, in that room.
    await expect(patch(id, { eventRecurrence: { freq: 'daily', interval: 7, overrides: { [day(14)]: { startTime: '18:30', roomId: room } } } }))
      .rejects.toMatchObject({ statusCode: 422 })
    // The usual time in that room doesn't clash.
    await patch(id, { eventRecurrence: { freq: 'daily', interval: 7, overrides: { [day(14)]: { roomId: room } } } })
  })

  it('a class moved into a room by a changed date blocks another from it', async () => {
    const room = await addResource('room', 'Second studio')
    await seedSeries({ eventRecurrence: { freq: 'daily', interval: 7, overrides: { [day(21)]: { roomId: room } } } })
    const other = await seedContentItem(db(), SITE, eventType, {
      title: 'One-off', slug: `one-off-${++seq}`, status: 'published', visibility: 'public',
      eventStartAt: at(21, '10:30'), eventEndAt: at(21, '11:30'),
    })
    await expect(patch(other, { eventRoomId: room })).rejects.toMatchObject({ statusCode: 422 })
  })
})

describe('people booked on a changed date', () => {
  it('get the "changed" email; people on other dates don\'t', async () => {
    const id = await seedSeries()
    const book = async (email: string, date: string, startsAt: string) => db().insert(eventRsvps).values({
      id: `rsvp-${++seq}`, siteId: SITE, contentItemId: id, email, name: 'V', seats: 1, status: 'confirmed',
      occurrenceDate: date, startsAt, confirmedAt: new Date().toISOString(),
    })
    await book('moved@dc.test', day(14), at(14, '10:00'))
    await book('same@dc.test', day(21), at(21, '10:00'))
    const before = (await row(id))!.eventRecurrence
    const after = { freq: 'daily' as const, interval: 7, overrides: { [day(14)]: { startTime: '12:00', location: 'Garden' } } }
    await db().update(contentItems).set({ eventRecurrence: after }).where(eq(contentItems.id, id))

    await reconcileBookings(as(), id, { timesChanged: false, placeChanged: false, previousRecurrence: before })
    const sentTo = (address: string) => mockSend.mock.calls.filter(c => JSON.stringify(c).includes(address))
    expect(sentTo('moved@dc.test')).toHaveLength(1)
    expect((sentTo('moved@dc.test')[0]![1] as { subject: string }).subject).toContain('Details changed')
    expect(sentTo('same@dc.test')).toHaveLength(0)
    const moved = await db().query.eventRsvps.findFirst({ where: and(eq(eventRsvps.email, 'moved@dc.test'), eq(eventRsvps.siteId, SITE)) })
    expect(moved?.startsAt).toBe(at(14, '12:00'))
  })
})

describe('showing a changed date', () => {
  it('the events API and the calendar file give that date its own time and place', async () => {
    const id = await seedSeries({ title: 'Shown series' })
    await db().update(contentItems).set({
      eventRecurrence: { freq: 'daily', interval: 7, overrides: { [day(14)]: { startTime: '15:00', endTime: '16:30', location: 'Garden' } } },
    }).where(eq(contentItems.id, id))

    const res = await (eventsHandler as Handler)(createMockEvent({ siteId: SITE, query: { from: day(13), to: day(15) } }) as unknown as H3Event) as { events?: Array<Record<string, unknown>>; data?: Array<Record<string, unknown>> }
    const list = (res.events ?? res.data ?? []) as Array<{ title: string; startAt?: string; eventStartAt?: string; location?: string | null; eventLocation?: string | null }>
    const shown = list.find(e => e.title === 'Shown series')
    expect(shown?.startAt ?? shown?.eventStartAt).toBe(at(14, '15:00'))
    expect(shown?.location ?? shown?.eventLocation).toBe('Garden')

    const ics = String(await (feedHandler as Handler)(createMockEvent({ siteId: SITE }) as unknown as H3Event))
    expect(ics).toContain(`DTSTART:${day(14).replaceAll('-', '')}T150000Z`)
    expect(ics).toContain('LOCATION:Garden')
  })
})

describe('backup', () => {
  it('carries changed dates, with their teacher and room by name', async () => {
    const teacher = await addResource('teacher', 'Backup cover')
    const room = await addResource('room', 'Backup studio')
    await addResource('teacher', 'Backup cover', TARGET)
    const targetRoom = await addResource('room', 'Backup studio', TARGET)
    await seedSeries({
      slug: 'backed-up-series',
      eventRecurrence: { freq: 'daily', interval: 7, overrides: { [day(14)]: { startTime: '09:00', teacherId: teacher, roomId: room } } },
    })
    const backup = await buildBackup(createMockEvent({ siteId: SITE }) as unknown as H3Event, SITE)
    const item = backup.content.find(c => c.slug === 'backed-up-series')
    expect(item?.eventRecurrence?.overrides?.[day(14)]).toEqual({ startTime: '09:00', teacherName: 'Backup cover', roomName: 'Backup studio' })

    await applyBackup(createMockEvent({ siteId: TARGET }) as unknown as H3Event, TARGET, backup, { what: ['content'], conflictMode: 'skip', authorId: editorId })
    const restored = await db().query.contentItems.findFirst({ where: and(eq(contentItems.siteId, TARGET), eq(contentItems.slug, 'backed-up-series')) })
    const change = restored?.eventRecurrence?.overrides?.[day(14)]
    expect(change).toMatchObject({ startTime: '09:00', roomId: targetRoom })
    expect(change?.teacherId).toBeTruthy()
    expect(change).not.toHaveProperty('teacherName')
  })
})
