import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'
import { auditLogs, eventRsvps } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

vi.mock('../../server/utils/email', () => ({
  loadEmailConfig: vi.fn().mockResolvedValue({ emailProvider: 'console' }),
  sendEmailWithConfig: vi.fn().mockResolvedValue({ ok: true }),
}))

const { default: patchRsvp } = await import('../../server/api/v1/rsvps/[id].patch')

const SITE = 'site-rsvp-door-01'
let editorId: string
let eventId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'door.localhost' })
  editorId = await seedUser(db, { email: 'editor@door.test', name: 'Editor' })
  await seedRole(db, editorId, SITE, 'editor')

  const eventType = await seedContentType(db, SITE, { slug: 'event', name: 'Events', singularName: 'Event' })
  eventId = await seedContentItem(db, SITE, eventType, {
    slug: 'workshop',
    title: 'Weekend Workshop',
    eventStartAt: '2027-06-15T10:00:00.000Z',
    eventRsvpEnabled: true,
    eventPrice: 25,
    eventCurrency: 'GBP',
  })
})

afterAll(teardownTestDb)

type Handler = (e: H3Event) => Promise<unknown>

function editorEvent(id: string, body: unknown) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: editorId, name: 'Editor', email: 'editor@door.test' } },
    params: { id },
    body,
  }) as unknown as H3Event
}

describe('PATCH /api/v1/rsvps/:id — paid at the door', () => {
  it('marks an unpaid RSVP as paid at the door, confirms it, calculates total, and audits', async () => {
    const db = getCurrentTestDb()
    const id = ulid()
    await db.insert(eventRsvps).values({
      id,
      siteId: SITE,
      contentItemId: eventId,
      email: 'walkin@example.com',
      name: 'Walk In',
      seats: 2,
      status: 'pending',
    })

    const res = await (patchRsvp as Handler)(editorEvent(id, { paymentStatus: 'paid' })) as Record<string, unknown>
    expect(res).toMatchObject({
      id,
      status: 'confirmed',
      paymentStatus: 'paid',
      paymentMethod: 'door',
      amountPaid: 50,
      currency: 'GBP',
    })

    const row = await db.query.eventRsvps.findFirst({ where: eq(eventRsvps.id, id) })
    expect(row?.paymentStatus).toBe('paid')
    expect(row?.paymentMethod).toBe('door')
    expect(row?.amountPaid).toBe(50)
    expect(row?.status).toBe('confirmed')

    const log = await db.query.auditLogs.findFirst({
      where: and(eq(auditLogs.resource, 'event_rsvp'), eq(auditLogs.resourceId, id)),
    })
    expect(log?.action).toBe('update')
  })

  it('refuses to mark a cancelled booking as paid', async () => {
    const db = getCurrentTestDb()
    const id = ulid()
    await db.insert(eventRsvps).values({
      id,
      siteId: SITE,
      contentItemId: eventId,
      email: 'cancelled@example.com',
      name: 'Cancelled Guest',
      seats: 1,
      status: 'cancelled',
    })

    await expect((patchRsvp as Handler)(editorEvent(id, { paymentStatus: 'paid' }))).rejects.toMatchObject({ statusCode: 409 })
  })
})

describe('PATCH /api/v1/rsvps/:id — who came', () => {
  it('marks a confirmed booking as came or didn\'t come, and clears it', async () => {
    const db = getCurrentTestDb()
    const id = ulid()
    await db.insert(eventRsvps).values({ id, siteId: SITE, contentItemId: eventId, email: 'came@example.com', name: 'Came', seats: 1, status: 'confirmed' })

    expect(await (patchRsvp as Handler)(editorEvent(id, { attendance: 'attended' }))).toMatchObject({ id, status: 'confirmed', attendance: 'attended' })
    let row = await db.query.eventRsvps.findFirst({ where: eq(eventRsvps.id, id) })
    expect(row).toMatchObject({ attendance: 'attended', status: 'confirmed' })
    expect(row!.attendanceAt).toBeTruthy()

    await (patchRsvp as Handler)(editorEvent(id, { attendance: 'no_show' }))
    expect(await db.query.eventRsvps.findFirst({ where: eq(eventRsvps.id, id) })).toMatchObject({ attendance: 'no_show' })

    await (patchRsvp as Handler)(editorEvent(id, { attendance: null }))
    row = await db.query.eventRsvps.findFirst({ where: eq(eventRsvps.id, id) })
    expect(row).toMatchObject({ attendance: null, attendanceAt: null })

    const audit = await db.query.auditLogs.findMany({ where: and(eq(auditLogs.resourceId, id), eq(auditLogs.resource, 'event_rsvp')) })
    expect(audit).toHaveLength(3)
  })

  it('refuses someone who isn\'t coming', async () => {
    const db = getCurrentTestDb()
    const id = ulid()
    await db.insert(eventRsvps).values({ id, siteId: SITE, contentItemId: eventId, email: 'waiting@example.com', name: 'Waiting', seats: 1, status: 'waitlist' })
    await expect((patchRsvp as Handler)(editorEvent(id, { attendance: 'attended' }))).rejects.toMatchObject({ statusCode: 409 })
  })
})
