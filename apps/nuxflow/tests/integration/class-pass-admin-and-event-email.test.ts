import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { classPasses, classPassHoldings, contentItems, contentTypes, eventRsvps } from '@nuxflow/db/schema'
import { ulid } from 'ulid'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const mockSendTemplatedEmail = vi.fn().mockResolvedValue({ ok: true })
vi.mock('../../server/utils/email-template', () => ({
  sendTemplatedEmail: (...args: unknown[]) => mockSendTemplatedEmail(...args),
}))

const { default: rsvpPostHandler } = await import('../../server/api/v1/rsvps/index.post')
const { default: passGetHandler } = await import('../../server/api/v1/class-passes/index.get')
const { default: passPatchHandler } = await import('../../server/api/v1/class-passes/[id].patch')

const SITE = 'site-evpass-01'
let adminId: string
let editorId: string
let eventItemId: string
let holdingId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()

  await seedSite(db, { id: SITE, domain: 'evpass.localhost' })
  adminId = await seedUser(db, { email: 'admin@evpass.test', name: 'Admin' })
  editorId = await seedUser(db, { email: 'editor@evpass.test', name: 'Editor' })
  await seedRole(db, adminId, SITE, 'admin')
  await seedRole(db, editorId, SITE, 'editor')

  const eventTypeId = ulid()
  await db.insert(contentTypes).values({
    id: eventTypeId,
    siteId: SITE,
    slug: 'event',
    name: 'Events',
    singularName: 'Event',
    isBuiltIn: false,
  })

  eventItemId = ulid()
  await db.insert(contentItems).values({
    id: eventItemId,
    siteId: SITE,
    typeId: eventTypeId,
    authorId: adminId,
    slug: 'morning-yoga',
    title: 'Morning Yoga',
    status: 'published',
    visibility: 'public',
    eventStartAt: '2026-12-01T09:00:00.000Z',
    eventRsvpEnabled: true,
  })

  const passId = ulid()
  await db.insert(classPasses).values({
    id: passId,
    siteId: SITE,
    name: '10 Class Pass',
    credits: 10,
    price: 80,
    currency: 'GBP',
  })

  holdingId = ulid()
  await db.insert(classPassHoldings).values({
    id: holdingId,
    siteId: SITE,
    passId,
    passName: '10 Class Pass',
    email: 'alice@example.com',
    name: '=Alice',
    creditsTotal: 10,
    creditsUsed: 2,
    amountPaid: 80,
    currency: 'GBP',
  })

  await db.insert(eventRsvps).values([
    {
      id: ulid(),
      siteId: SITE,
      contentItemId: eventItemId,
      occurrenceDate: '2026-12-01',
      name: 'Alice',
      email: 'alice@example.com',
      seats: 1,
      status: 'confirmed',
      passHoldingId: holdingId,
      creditsSpent: 1,
      paymentMethod: 'pass',
      paymentStatus: 'paid',
    },
    {
      id: ulid(),
      siteId: SITE,
      contentItemId: eventItemId,
      occurrenceDate: '2026-12-01',
      name: 'Bob',
      email: 'bob@example.com',
      seats: 1,
      status: 'waitlist',
    },
    {
      id: ulid(),
      siteId: SITE,
      contentItemId: eventItemId,
      occurrenceDate: '2026-12-08',
      name: 'Carol',
      email: 'carol@example.com',
      seats: 1,
      status: 'confirmed',
    },
  ])
})

afterAll(teardownTestDb)

type Handler = (e: H3Event) => Promise<unknown>

function adminEvent(opts: { body?: unknown; params?: Record<string, string>; query?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: adminId, name: 'Admin', email: 'admin@evpass.test' } },
    ...opts,
  }) as unknown as H3Event
}

function editorEvent(opts: { body?: unknown; params?: Record<string, string>; query?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: editorId, name: 'Editor', email: 'editor@evpass.test' } },
    ...opts,
  }) as unknown as H3Event
}

describe('POST /api/v1/rsvps — email-attendees', () => {
  it('emails only confirmed attendees on the selected date (and waitlist only when requested)', async () => {
    mockSendTemplatedEmail.mockClear()
    const res = await (rsvpPostHandler as Handler)(editorEvent({
      body: {
        action: 'email-attendees',
        event: eventItemId,
        date: '2026-12-01',
        subject: 'Bring a mat',
        message: 'See you tomorrow morning!\n\nDoors open at 8:45.',
      },
    })) as { total: number; sent: number; failed: number }

    expect(res).toEqual({ total: 1, sent: 1, failed: 0 })
    expect(mockSendTemplatedEmail).toHaveBeenCalledTimes(1)
    expect((mockSendTemplatedEmail.mock.calls[0]![1] as { to: string }).to).toBe('alice@example.com')

    mockSendTemplatedEmail.mockClear()
    const withWaitlist = await (rsvpPostHandler as Handler)(editorEvent({
      body: {
        action: 'email-attendees',
        event: eventItemId,
        date: '2026-12-01',
        subject: 'Update',
        message: 'Room changed.',
        includeWaitlist: true,
      },
    })) as { total: number; sent: number; failed: number }
    expect(withWaitlist).toEqual({ total: 2, sent: 2, failed: 0 })
  })
})

describe('Class pass admin — adjust holding, usage list, and CSV export', () => {
  it('adjusts sessions and expiry date on a holding and rejects used > total', async () => {
    const updated = await (passPatchHandler as Handler)(adminEvent({
      params: { id: holdingId },
      body: {
        action: 'update-holding',
        creditsTotal: 12,
        creditsUsed: 1,
        expiresAt: '2027-06-30T23:59:59.000Z',
      },
    })) as { creditsTotal: number; creditsUsed: number; expiresAt: string }
    expect(updated.creditsTotal).toBe(12)
    expect(updated.creditsUsed).toBe(1)
    expect(updated.expiresAt).toBe('2027-06-30T23:59:59.000Z')

    const row = await getCurrentTestDb().query.classPassHoldings.findFirst({ where: eq(classPassHoldings.id, holdingId) })
    expect(row?.creditsTotal).toBe(12)

    await expect((passPatchHandler as Handler)(adminEvent({
      params: { id: holdingId },
      body: { action: 'update-holding', creditsTotal: 5, creditsUsed: 6 },
    }))).rejects.toMatchObject({ statusCode: 422 })
  })

  it('returns booking usage for a pass holding', async () => {
    const res = await (passGetHandler as Handler)(adminEvent({ query: { holdingId } })) as { usage: Array<{ eventTitle: string; creditsSpent: number }> }
    expect(res.usage).toHaveLength(1)
    expect(res.usage[0]!.eventTitle).toBe('Morning Yoga')
    expect(res.usage[0]!.creditsSpent).toBe(1)
  })

  it('exports pass holders as CSV with formula neutralization', async () => {
    const csv = await (passGetHandler as Handler)(adminEvent({ query: { format: 'csv' } })) as string
    const lines = csv.split('\n')
    expect(lines[0]).toBe('id,name,email,pass,status,creditsRemaining,creditsUsed,creditsTotal,expiresAt,amountPaid,currency,discountCode,discount,tax,createdAt')
    expect(lines).toHaveLength(2)
    expect(csv).toContain('"\'=Alice"')
    expect(csv).toContain('"alice@example.com"')
  })
})
