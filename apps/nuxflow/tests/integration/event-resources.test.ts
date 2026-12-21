/**
 * Teachers and rooms (Admin → Teachers and rooms): the admin routes, picking them on an
 * event (REST and MCP), room clashes, a room's places capping the event's, showing them in
 * the events API and calendar files, and the per-site backup.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { addDays, floatingDate, todayIn } from '@nuxflow/canvas/events'
import { contentItems, eventResources } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'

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

const { default: resourcesGet } = await import('../../server/routes/_nuxflow/event-resources.get')
const { default: resourcesPost } = await import('../../server/routes/_nuxflow/event-resources.post')
const { default: patchHandler } = await import('../../server/api/v1/content/[id].patch')
const { default: eventsHandler } = await import('../../server/api/public/events.get')
const { default: feedHandler } = await import('../../server/routes/events.ics')
const { getRsvpEvent } = await import('../../server/utils/event-rsvp/slots')
const { buildBackup, applyBackup } = await import('../../server/utils/backup')
const { callTool } = await import('../../server/utils/mcp-tools')

const SITE = 'site-resources-01'
const TARGET = 'site-resources-02'
let editorId: string
let authorId: string
let eventType: string
let seq = 0
type Handler = (e: H3Event) => Promise<unknown>
const db = () => getCurrentTestDb()

const as = (userId: string, extra: Parameters<typeof createMockEvent>[0] = {}) =>
  createMockEvent({ siteId: SITE, session: { user: { id: userId, name: 'X', email: `${userId}@res.test` } }, ...extra }) as unknown as H3Event
const resources = (body: Record<string, unknown>, userId = editorId) =>
  (resourcesPost as Handler)(as(userId, { body })) as Promise<{ resource: { id: string } }>
const addResource = async (kind: 'teacher' | 'room', name: string, extra: Record<string, unknown> = {}) =>
  (await resources({ action: 'create', kind, name, ...extra })).resource.id
const patch = (id: string, body: Record<string, unknown>) => (patchHandler as Handler)(as(editorId, { params: { id }, body }))
const row = (id: string) => db().query.contentItems.findFirst({ where: eq(contentItems.id, id) })

// Times a few days out, on the site's own clock (UTC here).
const day = (n: number) => addDays(todayIn('UTC'), n)
const at = (n: number, time: string) => `${day(n)}T${time}:00.000Z`

async function seedEvent(overrides: Partial<typeof contentItems.$inferInsert> = {}) {
  return seedContentItem(db(), SITE, eventType, {
    title: `Class ${++seq}`,
    slug: `class-${seq}`,
    status: 'published',
    visibility: 'public',
    eventStartAt: at(5, '10:00'),
    eventEndAt: at(5, '11:00'),
    eventRsvpEnabled: true,
    ...overrides,
  })
}

beforeAll(async () => {
  await initTestDb()
  await seedSite(db(), { id: SITE, domain: 'res.localhost', timezone: 'UTC' })
  await seedSite(db(), { id: TARGET, domain: 'res-target.localhost', timezone: 'UTC' })
  editorId = await seedUser(db(), { email: 'editor@res.test' })
  authorId = await seedUser(db(), { email: 'author@res.test' })
  await seedRole(db(), editorId, SITE, 'editor')
  await seedRole(db(), authorId, SITE, 'author')
  eventType = await seedContentType(db(), SITE, { slug: 'event', name: 'Events', singularName: 'Event' })
  await seedContentType(db(), TARGET, { slug: 'event', name: 'Events', singularName: 'Event' })
})
afterAll(teardownTestDb)

describe('Admin → Teachers and rooms', () => {
  it('an editor adds, changes and lists them; an author can only list', async () => {
    const id = await addResource('teacher', 'Anna Lee', { description: 'Hatha and yin' })
    await resources({ action: 'update', id, name: 'Anna Lee-Smith' })
    const { resources: list } = await (resourcesGet as Handler)(as(authorId)) as { resources: Array<{ id: string; name: string; kind: string }> }
    expect(list.find(r => r.id === id)).toMatchObject({ name: 'Anna Lee-Smith', kind: 'teacher' })
    await expect(resources({ action: 'create', kind: 'room', name: 'Nope' }, authorId)).rejects.toMatchObject({ statusCode: 403 })
  })

  it('refuses a second one of the same kind and name, and keeps capacity for rooms only', async () => {
    await addResource('room', 'Studio Dup')
    await expect(addResource('room', 'Studio Dup')).rejects.toMatchObject({ statusCode: 409 })
    // A teacher can share a room's name.
    const teacher = await addResource('teacher', 'Studio Dup', { capacity: 5 })
    expect((await db().query.eventResources.findFirst({ where: eq(eventResources.id, teacher) }))?.capacity).toBeNull()
  })

  it('refuses a request from another site', async () => {
    const event = as(editorId, { body: { action: 'create', kind: 'room', name: 'X' }, headers: { 'sec-fetch-site': 'cross-site' } })
    await expect((resourcesPost as Handler)(event)).rejects.toMatchObject({ statusCode: 403 })
  })

  it('deleting one takes it off every event that had it', async () => {
    const room = await addResource('room', 'Doomed room')
    const item = await seedEvent({ eventRoomId: room, eventStartAt: at(40, '08:00'), eventEndAt: at(40, '09:00') })
    await resources({ action: 'delete', id: room })
    expect((await row(item))?.eventRoomId).toBeNull()
  })
})

describe('picking them on an event', () => {
  it('saves a teacher and room, and refuses one from another site or a hidden one', async () => {
    const teacher = await addResource('teacher', 'Picked teacher')
    const room = await addResource('room', 'Picked room')
    const item = await seedEvent({ eventStartAt: at(20, '07:00'), eventEndAt: at(20, '08:00') })
    await patch(item, { eventTeacherId: teacher, eventRoomId: room })
    expect(await row(item)).toMatchObject({ eventTeacherId: teacher, eventRoomId: room })

    // A room as the teacher: wrong kind.
    await expect(patch(item, { eventTeacherId: room })).rejects.toMatchObject({ statusCode: 422 })
    const [other] = await db().insert(eventResources).values({ id: `other-${++seq}`, siteId: TARGET, kind: 'room', name: 'Elsewhere' }).returning()
    await expect(patch(item, { eventRoomId: other!.id })).rejects.toMatchObject({ statusCode: 422 })

    // Hidden: stays where it is, but can't be picked again.
    await resources({ action: 'update', id: room, isActive: false })
    await patch(item, { title: 'Still in the hidden room', eventRoomId: room })
    const fresh = await seedEvent({ eventStartAt: at(21, '07:00'), eventEndAt: at(21, '08:00') })
    await expect(patch(fresh, { eventRoomId: room })).rejects.toMatchObject({ statusCode: 422 })
  })
})

describe('room clashes', () => {
  it('refuses a second live class in the room at the same time, naming the first', async () => {
    const room = await addResource('room', 'Clash studio')
    await seedEvent({ title: 'Morning flow', eventRoomId: room, eventStartAt: at(7, '10:00'), eventEndAt: at(7, '11:00') })
    const other = await seedEvent({ eventStartAt: at(7, '10:30'), eventEndAt: at(7, '11:30') })
    await expect(patch(other, { eventRoomId: room })).rejects.toMatchObject({ statusCode: 422, message: expect.stringContaining('Morning flow') })
    // Back to back is fine.
    await patch(other, { eventRoomId: room, eventStartAt: at(7, '11:00'), eventEndAt: at(7, '12:00') })
    expect((await row(other))?.eventRoomId).toBe(room)
  })

  it('checks every date of a series, and only live, going-ahead classes', async () => {
    const room = await addResource('room', 'Series studio')
    const oneOff = await seedEvent({ title: 'Workshop', eventRoomId: room, eventStartAt: at(14, '18:00'), eventEndAt: at(14, '20:00') })
    // Weekly from a week before the workshop, same time: its second date hits it.
    const series = await seedEvent({
      status: 'draft',
      eventStartAt: at(7, '18:30'),
      eventEndAt: at(7, '19:30'),
      eventRecurrence: { freq: 'weekly', interval: 1 },
    })
    // A draft holds no room, so this saves.
    await patch(series, { eventRoomId: room })
    await expect(patch(series, { status: 'published' })).rejects.toMatchObject({ statusCode: 422, message: expect.stringContaining('Workshop') })

    // Once the workshop is called off, the room is free.
    await db().update(contentItems).set({ eventStatus: 'cancelled' }).where(eq(contentItems.id, oneOff))
    await patch(series, { status: 'published' })
    expect((await row(series))?.status).toBe('published')
  })

  it('an all-day event holds the room all day', async () => {
    const room = await addResource('room', 'Hall')
    await seedEvent({ title: 'Open day', eventRoomId: room, eventAllDay: true, eventStartAt: floatingDate(day(30)), eventEndAt: null })
    const evening = await seedEvent({ eventStartAt: at(30, '19:00'), eventEndAt: at(30, '20:00') })
    await expect(patch(evening, { eventRoomId: room })).rejects.toMatchObject({ statusCode: 422, message: expect.stringContaining('Open day') })
  })
})

describe('a room caps the places', () => {
  it('offers the smaller of the event\'s and the room\'s places', async () => {
    const room = await addResource('room', 'Small room', { capacity: 4 })
    const big = await seedEvent({ eventRoomId: room, eventRsvpCapacity: 20, eventStartAt: at(50, '10:00'), eventEndAt: at(50, '11:00') })
    const open = await seedEvent({ eventRoomId: room, eventRsvpCapacity: null, eventStartAt: at(51, '10:00'), eventEndAt: at(51, '11:00') })
    const small = await seedEvent({ eventRoomId: room, eventRsvpCapacity: 2, eventStartAt: at(52, '10:00'), eventEndAt: at(52, '11:00') })
    expect((await getRsvpEvent(db(), SITE, big))?.eventRsvpCapacity).toBe(4)
    expect((await getRsvpEvent(db(), SITE, open))?.eventRsvpCapacity).toBe(4)
    expect((await getRsvpEvent(db(), SITE, small))?.eventRsvpCapacity).toBe(2)
    expect(await getRsvpEvent(db(), SITE, small)).toMatchObject({ roomName: 'Small room' })
  })
})

describe('showing them', () => {
  it('the events API gives each event its teacher and room, and filters by either', async () => {
    const teacher = await addResource('teacher', 'Ben Shown')
    const room = await addResource('room', 'Shown room')
    const item = await seedEvent({ title: 'Shown class', eventTeacherId: teacher, eventRoomId: room, eventStartAt: at(60, '09:00'), eventEndAt: at(60, '10:00') })
    await seedEvent({ title: 'Someone else', eventStartAt: at(60, '12:00'), eventEndAt: at(60, '13:00') })
    const query = { from: floatingDate(day(59)), to: floatingDate(day(61)) }
    type Listed = { events: Array<{ id: string; teacher: { name: string } | null; room: { name: string } | null }> }
    const all = await (eventsHandler as Handler)(as(editorId, { query })) as Listed
    expect(all.events.find(e => e.id === item)).toMatchObject({ teacher: { name: 'Ben Shown' }, room: { name: 'Shown room' } })
    const byTeacher = await (eventsHandler as Handler)(as(editorId, { query: { ...query, teacher } })) as Listed
    expect(byTeacher.events.map(e => e.id)).toEqual([item])
    const byRoom = await (eventsHandler as Handler)(as(editorId, { query: { ...query, room } })) as Listed
    expect(byRoom.events.map(e => e.id)).toEqual([item])

    const ics = await (feedHandler as Handler)(as(editorId)) as string
    expect(ics).toContain('LOCATION:Shown room')
    expect(ics).toContain('With Ben Shown')
  })

  it('MCP lists them with their ids', async () => {
    const event = createMockEvent({ siteId: SITE, apiKeyUserId: editorId, apiKeyRole: 'editor', apiKeyScopes: ['read:content'] }) as unknown as H3Event
    const out = await callTool('list_teachers_and_rooms', {}, { event, db: db(), siteId: SITE, apiKeyUserId: editorId, apiKeyRole: 'editor' } as never) as { content: Array<{ text: string }> }
    const parsed = JSON.parse(out.content[0]!.text) as { teachersAndRooms: Array<{ name: string; kind: string }> }
    expect(parsed.teachersAndRooms).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Ben Shown', kind: 'teacher' })]))
  })
})

describe('the per-site backup', () => {
  it('carries teachers and rooms, and relinks events to them by name', async () => {
    const teacher = await addResource('teacher', 'Backed-up teacher', { description: 'Bio' })
    const room = await addResource('room', 'Backed-up room', { capacity: 12 })
    await seedEvent({ slug: 'backed-up-class', eventTeacherId: teacher, eventRoomId: room, eventStartAt: at(70, '09:00'), eventEndAt: at(70, '10:00') })

    const backup = await buildBackup(createMockEvent({ siteId: SITE }) as unknown as H3Event, SITE)
    expect(backup.eventResources).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'room', name: 'Backed-up room', capacity: 12 })]))
    expect(backup.content.find(c => c.slug === 'backed-up-class')).toMatchObject({ eventTeacherName: 'Backed-up teacher', eventRoomName: 'Backed-up room' })

    const result = await applyBackup(createMockEvent({ siteId: TARGET }) as unknown as H3Event, TARGET, backup, { what: ['content'], conflictMode: 'skip', authorId: editorId })
    expect(result.eventResources?.created).toBeGreaterThan(0)
    const restored = await db().query.contentItems.findFirst({ where: and(eq(contentItems.siteId, TARGET), eq(contentItems.slug, 'backed-up-class')) })
    const targetRoom = await db().query.eventResources.findFirst({ where: and(eq(eventResources.siteId, TARGET), eq(eventResources.name, 'Backed-up room')) })
    expect(targetRoom).toMatchObject({ capacity: 12, kind: 'room' })
    expect(restored?.eventRoomId).toBe(targetRoom!.id)
    expect(restored?.eventTeacherId).not.toBeNull()
  })
})
