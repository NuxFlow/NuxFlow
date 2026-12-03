/**
 * Holiday-let enquiries: a visitor picks nights on an Availability calendar block with enquiries
 * on and sends their details. It lands in the Inbox as a lead under "Holiday-let enquiries" and
 * the team is told; booked nights, the minimum stay, a switched-off block, the honeypot and the
 * demo are all refused or quietly dropped.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { availabilityBlocks, emailMessages, mailboxes, notifications } from '@nuxflow/db/schema'
import { addDays, todayIn } from '@nuxflow/canvas/events'
import { nightsBetween, parseStayEnquiry, stayProblem } from '@nuxflow/canvas/stays'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
vi.mock('../../server/utils/rate-limit', () => ({ rateLimit: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../../server/utils/webpush', () => ({
  broadcastPushToSite: vi.fn().mockResolvedValue(undefined),
  sendPushToUser: vi.fn().mockResolvedValue({ total: 0, delivered: 0, removed: 0 }),
}))
let demo = false
vi.mock('../../server/utils/demo-mode', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isDemoMode: () => demo,
}))

const { default: postRoute } = await import('../../server/routes/_nuxflow/availability.post')

type Handler = (e: H3Event) => Promise<unknown>
const SITE = 'site-stays-01'
const db = () => getCurrentTestDb()
const today = todayIn('UTC')
const d = (n: number) => addDays(today, n)
let editorId: string
let itemId: string

const calendar = (props: Record<string, unknown>) => ({
  blocks: [{ id: 'cal-1', type: 'canvas-availability', props: { title: 'Availability', ...props } }],
})

function enquire(body: Record<string, unknown>, opts: { foreign?: boolean } = {}) {
  return (postRoute as Handler)(createMockEvent({
    siteId: SITE,
    method: 'POST',
    headers: { 'host': 'stays.localhost', 'sec-fetch-site': opts.foreign ? 'cross-site' : 'same-origin' },
    body: {
      action: 'enquire',
      path: 'the-barn',
      block: 'cal-1',
      arrive: d(10),
      leave: d(13),
      guests: 2,
      name: 'Ann Lee',
      email: 'ann@visitors.test',
      ...body,
    },
  }) as unknown as H3Event)
}

beforeAll(async () => {
  await initTestDb()
  await seedSite(db(), { id: SITE, domain: 'stays.localhost' })
  editorId = await seedUser(db(), { email: 'editor@stays.test' })
  await seedRole(db(), editorId, SITE, 'editor')
  const type = await seedContentType(db(), SITE, { slug: 'canvas', name: 'Page' })
  itemId = await seedContentItem(db(), SITE, type, {
    slug: 'the-barn',
    title: 'The Barn',
    status: 'published',
    visibility: 'public',
    content: calendar({ enquiries: true, minNights: 2, maxGuests: 4 }),
  })
  await seedContentItem(db(), SITE, type, { slug: 'no-enquiries', title: 'Closed', status: 'published', visibility: 'public', content: calendar({}) })
  // Booked from day 20 to day 23 (guests leave on day 23).
  await db().insert(availabilityBlocks).values({ id: 'blk-1', siteId: SITE, contentItemId: itemId, startDate: d(20), endDate: d(23) })
})
afterAll(teardownTestDb)

describe('the date rules', () => {
  it('reads the block settings leniently', () => {
    expect(parseStayEnquiry({})).toEqual({ enabled: false, minNights: 1, maxGuests: 6 })
    expect(parseStayEnquiry({ enquiries: 'true', minNights: '3', maxGuests: 999 })).toEqual({ enabled: true, minNights: 3, maxGuests: 50 })
    expect(parseStayEnquiry({ enquiries: true, minNights: 0, maxGuests: '' })).toMatchObject({ minNights: 1, maxGuests: 6 })
  })

  it('checks the dates in order of what the visitor needs to fix', () => {
    const booked = [{ start: '2027-05-10', end: '2027-05-12' }]
    const today = '2027-05-01'
    expect(stayProblem('bad', '2027-05-03', today, { minNights: 1 }, [])).toBe('Please choose your dates.')
    expect(stayProblem('2027-04-30', '2027-05-03', today, { minNights: 1 }, [])).toMatch(/passed/)
    expect(stayProblem('2027-05-03', '2027-05-03', today, { minNights: 1 }, [])).toMatch(/after your arrival/)
    expect(stayProblem('2027-05-03', '2027-05-04', today, { minNights: 2 }, [])).toBe('The minimum stay is 2 nights.')
    expect(stayProblem('2027-05-03', '2027-07-30', today, { minNights: 1 }, [])).toMatch(/longer than 60/)
    expect(stayProblem('2027-05-08', '2027-05-11', today, { minNights: 1 }, booked)).toMatch(/already booked/)
    // Leaving on the day the next guests arrive, and arriving the day others leave, are fine.
    expect(stayProblem('2027-05-07', '2027-05-10', today, { minNights: 1 }, booked)).toBeNull()
    expect(stayProblem('2027-05-12', '2027-05-14', today, { minNights: 1 }, booked)).toBeNull()
    expect(nightsBetween('2027-03-27', '2027-03-29')).toBe(2)
  })
})

describe('sending an enquiry', () => {
  it('puts it in the Inbox as a lead and tells the team', async () => {
    await expect(enquire({ guests: 3, phone: '07700 900000', message: 'Can we bring a dog?' })).resolves.toEqual({ sent: true })
    const box = await db().query.mailboxes.findFirst({ where: and(eq(mailboxes.siteId, SITE), eq(mailboxes.localPart, 'stays')) })
    expect(box).toMatchObject({ name: 'Holiday-let enquiries', kind: 'inbox', notify: false })
    const msg = await db().query.emailMessages.findFirst({ where: eq(emailMessages.mailboxId, box!.id) })
    expect(msg).toMatchObject({ siteId: SITE, direction: 'inbound', category: 'lead', fromAddress: 'ann@visitors.test', fromName: 'Ann Lee', toAddress: 'stays@stays.localhost' })
    expect(msg!.subject).toMatch(/^Stay enquiry: .+ \(3 nights\), 3 guests$/)
    expect(msg!.textBody).toContain('Can we bring a dog?')
    expect(msg!.textBody).toContain('Phone: 07700 900000')
    expect(msg!.textBody).toContain('The Barn (/the-barn)')
    const notes = await db().select().from(notifications).where(and(eq(notifications.type, 'availability.enquiry'), eq(notifications.userId, editorId)))
    expect(notes).toHaveLength(1)
    expect(notes[0]!.title).toBe('Stay enquiry from Ann Lee')
  })

  it('reuses the one mailbox', async () => {
    await enquire({ name: 'Bo', email: 'bo@visitors.test', arrive: d(30), leave: d(32) })
    const boxes = await db().select().from(mailboxes).where(and(eq(mailboxes.siteId, SITE), eq(mailboxes.localPart, 'stays')))
    expect(boxes).toHaveLength(1)
  })

  it('refuses booked nights, a short stay, too many guests and a past arrival', async () => {
    await expect(enquire({ arrive: d(18), leave: d(21) })).rejects.toMatchObject({ statusCode: 422, message: expect.stringMatching(/already booked/) })
    await expect(enquire({ arrive: d(40), leave: d(41) })).rejects.toMatchObject({ statusCode: 422, message: 'The minimum stay is 2 nights.' })
    await expect(enquire({ guests: 5 })).rejects.toMatchObject({ statusCode: 422, message: expect.stringMatching(/sleeps up to 4/) })
    await expect(enquire({ arrive: d(-2), leave: d(1) })).rejects.toMatchObject({ statusCode: 422, message: expect.stringMatching(/passed/) })
    // Leaving the day the booked guests arrive is fine.
    await expect(enquire({ arrive: d(18), leave: d(20) })).resolves.toEqual({ sent: true })
  })

  it('refuses a calendar without enquiries, an unknown block or page, and another site', async () => {
    await expect(enquire({ path: 'no-enquiries' })).rejects.toMatchObject({ statusCode: 404 })
    await expect(enquire({ block: 'nope' })).rejects.toMatchObject({ statusCode: 404 })
    await expect(enquire({ path: 'missing' })).rejects.toMatchObject({ statusCode: 404 })
    await expect(enquire({}, { foreign: true })).rejects.toMatchObject({ statusCode: 403 })
  })

  it('drops a bot that fills the honeypot, and is off in the demo', async () => {
    const before = (await db().select().from(emailMessages).where(eq(emailMessages.siteId, SITE))).length
    await expect(enquire({ website: 'spam.example' })).resolves.toEqual({ sent: true })
    expect(await db().select().from(emailMessages).where(eq(emailMessages.siteId, SITE))).toHaveLength(before)
    demo = true
    try {
      await expect(enquire({})).rejects.toMatchObject({ statusCode: 403 })
    }
    finally {
      demo = false
    }
  })
})
