/**
 * Admin → Today's bookings: one day's confirmed event bookings and appointments in the site's
 * time zone (all-day dates, late-evening starts and multi-day events included), and ticking
 * people off on the door list.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { appointments, contentTypes, eventRsvps } from '@nuxflow/db/schema'
import type { DayList } from '../../shared/lib/booking-types'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedContentItem, seedContentType, seedRole, seedSite, seedUser } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { default: getRoute } = await import('../../server/routes/_nuxflow/bookings-today.get')
const { default: postRoute } = await import('../../server/routes/_nuxflow/bookings-today.post')

type Handler = (e: H3Event) => Promise<unknown>
const SITE = 'site-today-01'
const OTHER = 'site-today-02'
const DAY = '2027-07-15'
const db = () => getCurrentTestDb()
let editorId: string
let authorId: string
let seq = 0

function ev(opts: { userId?: string; body?: unknown; query?: Record<string, string>; site?: string; foreign?: boolean } = {}) {
  return createMockEvent({
    siteId: opts.site ?? SITE,
    session: opts.userId ? { user: { id: opts.userId, name: 'U', email: 'staff@today.test' } } : undefined,
    body: opts.body,
    query: opts.query,
    method: opts.body !== undefined ? 'POST' : 'GET',
    headers: { 'host': 'today.localhost', 'sec-fetch-site': opts.foreign ? 'cross-site' : 'same-origin' },
  }) as unknown as H3Event
}

const list = (query: Record<string, string> = { date: DAY }) => (getRoute as Handler)(ev({ userId: editorId, query })) as Promise<DayList>

async function rsvp(itemId: string, startsAt: string, name: string, extra: Partial<typeof eventRsvps.$inferInsert> = {}, site = SITE) {
  const id = `rsvp-${++seq}`
  await db().insert(eventRsvps).values({ id, siteId: site, contentItemId: itemId, email: `${name.toLowerCase()}@visitors.test`, name, seats: 1, status: 'confirmed', startsAt, ...extra })
  return id
}

async function appointment(startsAt: string, name: string, status: 'confirmed' | 'cancelled' = 'confirmed') {
  const id = `appt-${++seq}`
  const end = new Date(Date.parse(startsAt) + 3_600_000).toISOString()
  await db().insert(appointments).values({ id, siteId: SITE, contentItemId: 'x', blockId: 'b', serviceName: 'Massage', email: `${name.toLowerCase()}@visitors.test`, name, phone: '07700 900000', startsAt, endsAt: end, blockedUntil: end, status })
  return id
}

let yogaId: string
let samId: string
let apptId: string

beforeAll(async () => {
  await initTestDb()
  // New York: the site's day runs 04:00Z to 04:00Z the next day in July.
  await seedSite(db(), { id: SITE, domain: 'today.localhost', timezone: 'America/New_York' })
  await seedSite(db(), { id: OTHER, domain: 'other.localhost', timezone: 'UTC' })
  editorId = await seedUser(db(), { email: 'editor@today.test' })
  await seedRole(db(), editorId, SITE, 'editor')
  authorId = await seedUser(db(), { email: 'author@today.test' })
  await seedRole(db(), authorId, SITE, 'author')
  const type = await seedContentType(db(), SITE, { slug: 'event', name: 'Event' })
  const otherType = await seedContentType(db(), OTHER, { slug: 'event', name: 'Event' })

  // 18:00 in New York, priced and not yet paid.
  yogaId = await seedContentItem(db(), SITE, type, { slug: 'yoga', title: 'Evening yoga', eventStartAt: '2027-07-15T22:00:00.000Z', eventPrice: 10, eventCurrency: 'GBP', eventLocation: 'The hall' })
  samId = await rsvp(yogaId, '2027-07-15T22:00:00.000Z', 'Sam', { seats: 2 })
  await rsvp(yogaId, '2027-07-15T22:00:00.000Z', 'Paid', { paymentStatus: 'paid', paymentMethod: 'card' })
  await rsvp(yogaId, '2027-07-15T22:00:00.000Z', 'Gone', { status: 'cancelled' })
  await rsvp(yogaId, '2027-07-15T22:00:00.000Z', 'Waiting', { status: 'waitlist' })

  // All day on the 15th: stored as UTC midnight, which is the evening before in New York.
  const fair = await seedContentItem(db(), SITE, type, { slug: 'fair', title: 'Summer fair', eventStartAt: '2027-07-15T00:00:00.000Z', eventAllDay: true })
  await rsvp(fair, '2027-07-15T00:00:00.000Z', 'Fay')

  // 22:00 on the 15th in New York is already the 16th in UTC.
  const late = await seedContentItem(db(), SITE, type, { slug: 'late', title: 'Late show', eventStartAt: '2027-07-16T02:00:00.000Z' })
  await rsvp(late, '2027-07-16T02:00:00.000Z', 'Lee')

  // A three-day course that started on the 14th.
  const course = await seedContentItem(db(), SITE, type, { slug: 'course', title: 'Pottery course', eventStartAt: '2027-07-14T13:00:00.000Z', eventEndAt: '2027-07-16T20:00:00.000Z' })
  await rsvp(course, '2027-07-14T13:00:00.000Z', 'Cora')

  // The next day's event, and another site's.
  const tomorrow = await seedContentItem(db(), SITE, type, { slug: 'tomorrow', title: 'Tomorrow', eventStartAt: '2027-07-16T14:00:00.000Z' })
  await rsvp(tomorrow, '2027-07-16T14:00:00.000Z', 'Tom')
  const elsewhere = await seedContentItem(db(), OTHER, otherType, { slug: 'elsewhere', title: 'Elsewhere', eventStartAt: '2027-07-15T22:00:00.000Z' })
  await rsvp(elsewhere, '2027-07-15T22:00:00.000Z', 'Olly', {}, OTHER)

  apptId = await appointment('2027-07-15T14:00:00.000Z', 'Ann') // 10:00 in New York
  await appointment('2027-07-15T15:00:00.000Z', 'Cancelled', 'cancelled')
  await appointment('2027-07-16T13:00:00.000Z', 'Next') // the 16th
})
afterAll(teardownTestDb)

describe('the day list', () => {
  it('is for the team only', async () => {
    await expect((getRoute as Handler)(ev({ query: { date: DAY } }))).rejects.toMatchObject({ statusCode: 401 })
    await expect((getRoute as Handler)(ev({ userId: authorId, query: { date: DAY } }))).rejects.toMatchObject({ statusCode: 403 })
  })

  it('lists the site\'s day in time order, confirmed bookings only', async () => {
    const day = await list()
    expect(day).toMatchObject({ date: DAY, timeZone: 'America/New_York', truncated: false })
    expect(day.entries.map(e => e.title)).toEqual(['Pottery course', 'Summer fair', 'Massage', 'Evening yoga', 'Late show'])
    const yoga = day.entries.find(e => e.title === 'Evening yoga')!
    expect(yoga).toMatchObject({ kind: 'event', location: 'The hall', adminUrl: `/admin/events/${yogaId}` })
    expect(yoga.people.map(p => p.name).sort()).toEqual(['Paid', 'Sam'])
    expect(yoga.people.find(p => p.name === 'Sam')).toMatchObject({ seats: 2, dueAtDoor: 20, currency: 'GBP', attended: false })
    expect(yoga.people.find(p => p.name === 'Paid')).toMatchObject({ paymentStatus: 'paid', dueAtDoor: null })
    const massage = day.entries.find(e => e.kind === 'appointment')!
    expect(massage.people).toEqual([expect.objectContaining({ id: apptId, name: 'Ann', phone: '07700 900000' })])
    expect(JSON.stringify(day)).not.toContain('Olly')
  })

  it('shows another day when asked', async () => {
    const next = await list({ date: '2027-07-16' })
    // The course is on all three of its days; it started earliest.
    expect(next.entries.map(e => e.title)).toEqual(['Pottery course', 'Massage', 'Tomorrow'])
  })

  it('shows a series date\'s changed place, not the usual one', async () => {
    const type = (await db().query.contentTypes.findFirst({ where: and(eq(contentTypes.siteId, SITE), eq(contentTypes.slug, 'event')) }))!.id
    const series = await seedContentItem(db(), SITE, type, {
      slug: 'weekly-class',
      title: 'Weekly class',
      eventStartAt: '2027-07-22T14:00:00.000Z',
      eventLocation: 'Main studio',
      eventRecurrence: { freq: 'weekly', interval: 1, overrides: { '2027-07-29': { location: 'Garden room' } } },
    })
    await rsvp(series, '2027-07-22T14:00:00.000Z', 'First', { occurrenceDate: '2027-07-22' })
    await rsvp(series, '2027-07-29T14:00:00.000Z', 'Second', { occurrenceDate: '2027-07-29' })
    expect((await list({ date: '2027-07-22' })).entries.find(e => e.title === 'Weekly class')).toMatchObject({ location: 'Main studio' })
    expect((await list({ date: '2027-07-29' })).entries.find(e => e.title === 'Weekly class')).toMatchObject({ location: 'Garden room' })
  })
})

describe('ticking people off', () => {
  // The bookings are on 15 July 2027 (New York): it's that afternoon now.
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2027-07-15T20:00:00.000Z')) })
  afterAll(() => { vi.useRealTimers() })

  const tick = (body: Record<string, unknown>, opts: { userId?: string; site?: string; foreign?: boolean } = {}) =>
    (postRoute as Handler)(ev({ userId: opts.userId ?? editorId, site: opts.site, foreign: opts.foreign, body: { action: 'attendance', ...body } }))

  it('records and clears an arrival, for events and appointments', async () => {
    expect(await tick({ kind: 'event', id: samId, attended: true })).toEqual({ attended: true, attendance: 'attended' })
    expect(await tick({ kind: 'appointment', id: apptId, attended: true })).toEqual({ attended: true, attendance: 'attended' })
    const day = await list()
    expect(day.entries.find(e => e.title === 'Evening yoga')!.people.find(p => p.id === samId)!.attended).toBe(true)
    expect(day.entries.find(e => e.kind === 'appointment')!.people[0]!.attended).toBe(true)
    const row = await db().query.eventRsvps.findFirst({ where: eq(eventRsvps.id, samId) })
    expect(row).toMatchObject({ attendance: 'attended' })
    expect(row!.attendanceAt).toBeTruthy()

    await tick({ kind: 'event', id: samId, attended: false })
    expect(await db().query.eventRsvps.findFirst({ where: eq(eventRsvps.id, samId) })).toMatchObject({ attendance: null, attendanceAt: null })
  })

  it('marks a no-show, and clears it', async () => {
    expect(await tick({ kind: 'event', id: samId, attendance: 'no_show' })).toEqual({ attended: false, attendance: 'no_show' })
    expect(await tick({ kind: 'appointment', id: apptId, attendance: 'no_show' })).toEqual({ attended: false, attendance: 'no_show' })
    const day = await list()
    expect(day.entries.find(e => e.title === 'Evening yoga')!.people.find(p => p.id === samId)).toMatchObject({ attended: false, attendance: 'no_show' })
    expect(await db().query.appointments.findFirst({ where: eq(appointments.id, apptId) })).toMatchObject({ attendance: 'no_show' })

    await tick({ kind: 'event', id: samId, attendance: null })
    expect(await db().query.eventRsvps.findFirst({ where: eq(eventRsvps.id, samId) })).toMatchObject({ attendance: null, attendanceAt: null })
    await expect(tick({ kind: 'event', id: samId })).rejects.toMatchObject({ statusCode: 422 })
  })

  it('refuses a booking whose day hasn\'t come yet, but lets a mark be cleared', async () => {
    const tom = (await db().query.eventRsvps.findFirst({ where: eq(eventRsvps.name, 'Tom') }))!
    await expect(tick({ kind: 'event', id: tom.id, attended: true })).rejects.toMatchObject({ statusCode: 422 })
    const next = (await db().query.appointments.findFirst({ where: eq(appointments.name, 'Next') }))!
    await expect(tick({ kind: 'appointment', id: next.id, attendance: 'no_show' })).rejects.toMatchObject({ statusCode: 422 })
    expect(await tick({ kind: 'event', id: tom.id, attendance: null })).toEqual({ attended: false, attendance: null })
    // Late show: 22:00 on the 15th in New York (already the 16th in UTC) counts as today.
    const lee = (await db().query.eventRsvps.findFirst({ where: eq(eventRsvps.name, 'Lee') }))!
    expect(await tick({ kind: 'event', id: lee.id, attended: true })).toEqual({ attended: true, attendance: 'attended' })
  })

  it('refuses another site\'s booking, a cancelled one, another site\'s page and authors', async () => {
    const olly = (await db().query.eventRsvps.findFirst({ where: eq(eventRsvps.name, 'Olly') }))!
    await expect(tick({ kind: 'event', id: olly.id, attended: true })).rejects.toMatchObject({ statusCode: 404 })
    const gone = (await db().query.eventRsvps.findFirst({ where: eq(eventRsvps.name, 'Gone') }))!
    await expect(tick({ kind: 'event', id: gone.id, attended: true })).rejects.toMatchObject({ statusCode: 404 })
    await expect(tick({ kind: 'event', id: samId, attended: true }, { foreign: true })).rejects.toMatchObject({ statusCode: 403 })
    await expect(tick({ kind: 'event', id: samId, attended: true }, { userId: authorId })).rejects.toMatchObject({ statusCode: 403 })
  })
})
