/**
 * Integration test for server/scheduled/prune-old-data.ts's revision-pruning cap.
 *
 * Regression coverage for an unbounded N+1 query pattern: the old implementation ran
 * one D1 query per overflowing content item with no cap on how many items it processed
 * in a single scheduled run, and passed every resulting DELETE statement into a single
 * unbounded db.batch() call. This is the same class of failure documented at length in
 * d1-export.ts's module comment and CLAUDE.md's D1 section (D1's paid-plan cap is 1,000
 * queries per Worker invocation). The fix caps processing to MAX_OVERFLOW_ITEMS_PER_RUN
 * (100) items per run and chunks the DELETE batch — items left over are still
 * overflowing and get caught on the next scheduled run, since pruning is inherently
 * re-triggerable and doesn't need to be exhaustive in one pass.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { ulid } from 'ulid'
import { aiGenerationJobs, contentRevisions, eventRsvps, mailingListSubscribers, sessions, verifications } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { seedSite, seedUser, seedContentType, seedContentItem } from '../helpers/seed'
import { pruneOldData } from '../../server/scheduled/prune-old-data'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const SITE = 'site-prune-01'
const TOTAL_OVERFLOWING_ITEMS = 105
const MAX_OVERFLOW_ITEMS_PER_RUN = 100 // mirrors the constant in prune-old-data.ts

const itemIds: string[] = []
let userId: string
let originalConfig: typeof globalThis.useRuntimeConfig

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()

  await seedSite(db, { id: SITE, domain: 'prune.localhost' })
  userId = await seedUser(db, { email: 'admin@prune.test' })
  const typeId = await seedContentType(db, SITE, { slug: 'post', name: 'Posts', singularName: 'Post' })

  // revisionRetentionCount is forced to 1 for this test so every item only needs 2
  // revisions to overflow, keeping the seed size manageable while still exceeding
  // MAX_OVERFLOW_ITEMS_PER_RUN (105 > 100).
  originalConfig = globalThis.useRuntimeConfig
  globalThis.useRuntimeConfig = () => ({
    auditLogRetentionDays: 90,
    revisionRetentionCount: 1,
    betterAuthSecret: 'test-secret-exactly-32-chars-ok!',
    cloudflareAccountId: '',
    cloudflareStreamToken: '',
    nuxtPublic: {},
    public: { i18n: { defaultLocale: 'en' } },
  }) as typeof globalThis.useRuntimeConfig

  for (let i = 0; i < TOTAL_OVERFLOWING_ITEMS; i++) {
    const itemId = await seedContentItem(db, SITE, typeId, {
      slug: `prune-post-${i}`,
      title: `Prune Post ${i}`,
    })
    itemIds.push(itemId)
  }

  // Two revisions per item (> retention count of 1, so every item overflows by exactly 1).
  const revisionRows = itemIds.flatMap((itemId, i) => [
    { id: ulid(), itemId, title: `Rev A ${i}`, createdAt: '2026-01-01 00:00:00' },
    { id: ulid(), itemId, title: `Rev B ${i}`, createdAt: '2026-01-02 00:00:00' },
  ])
  await db.insert(contentRevisions).values(revisionRows)
})

afterAll(async () => {
  globalThis.useRuntimeConfig = originalConfig
  await teardownTestDb()
})

describe('pruneOldData() revision cap', () => {
  it('processes at most MAX_OVERFLOW_ITEMS_PER_RUN overflowing items in a single run', async () => {
    const db = getCurrentTestDb()

    const result = await pruneOldData()

    // Exactly 100 items pruned (one revision each), not all 105.
    expect(result.prunedRevisions).toBe(MAX_OVERFLOW_ITEMS_PER_RUN)

    const remainingRevisions = await db.query.contentRevisions.findMany({})
    // 105 items * 2 revisions - 100 pruned = 110 remaining
    expect(remainingRevisions).toHaveLength(TOTAL_OVERFLOWING_ITEMS * 2 - MAX_OVERFLOW_ITEMS_PER_RUN)
  })

  it('catches the leftover overflowing items on the next run', async () => {
    const db = getCurrentTestDb()

    const result = await pruneOldData()

    // Only the remaining 5 items were still overflowing.
    expect(result.prunedRevisions).toBe(TOTAL_OVERFLOWING_ITEMS - MAX_OVERFLOW_ITEMS_PER_RUN)

    const remainingRevisions = await db.query.contentRevisions.findMany({})
    // Every item now has exactly 1 revision left (105 total).
    expect(remainingRevisions).toHaveLength(TOTAL_OVERFLOWING_ITEMS)
  })

  it('returns zero for every category once nothing is left to prune', async () => {
    const result = await pruneOldData()
    expect(result.prunedRevisions).toBe(0)
  })
})

describe('pruneOldData() AI generation jobs', () => {
  // Jobs are driven step-by-step by the admin page, so a job whose tab was closed for good
  // just stops — the prune marks it failed after a week, and removes finished jobs after 90 days.
  it('fails jobs abandoned mid-run, deletes old finished jobs, and leaves recent ones alone', async () => {
    const db = getCurrentTestDb()
    const old = '2020-01-01 00:00:00'
    const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString().replace('T', ' ').slice(0, 19)
    const job = (id: string, status: 'generating' | 'planning' | 'complete', updatedAt?: string) => ({
      id, siteId: SITE, userId, prompt: 'A site', type: 'site' as const, status, ...(updatedAt && { updatedAt }),
    })
    await db.insert(aiGenerationJobs).values([
      job('job-abandoned', 'generating', tenDaysAgo),
      job('job-abandoned-plan', 'planning', tenDaysAgo),
      job('job-old-done', 'complete', old),
      job('job-recent', 'generating'),
    ])

    const result = await pruneOldData()

    expect(result.abandonedAiJobs).toBe(2)
    const rows = await db.query.aiGenerationJobs.findMany()
    const byId = new Map(rows.map(r => [r.id, r]))
    expect(byId.get('job-abandoned')?.status).toBe('failed')
    expect(byId.get('job-abandoned')?.error).toMatch(/Abandoned/)
    expect(byId.has('job-old-done')).toBe(false)
    expect(byId.get('job-recent')?.status).toBe('generating')
  })
})

describe('pruneOldData() people’s unconfirmed requests and expired sign-in state', () => {
  it('deletes what nobody confirmed and what has expired, and keeps the rest', async () => {
    const db = getCurrentTestDb()
    const old = '2020-01-01 00:00:00'
    const typeId = await seedContentType(db, SITE, { slug: 'event', name: 'Events', singularName: 'Event' })
    const eventId = await seedContentItem(db, SITE, typeId, { slug: `prune-event-${ulid()}`, title: 'Event' })
    await db.insert(eventRsvps).values([
      { id: 'rsvp-stale', siteId: SITE, contentItemId: eventId, email: 'stale@x.test', name: 'S', status: 'pending', createdAt: old },
      { id: 'rsvp-fresh', siteId: SITE, contentItemId: eventId, email: 'fresh@x.test', name: 'F', status: 'pending' },
      { id: 'rsvp-confirmed', siteId: SITE, contentItemId: eventId, email: 'kept@x.test', name: 'K', status: 'confirmed', createdAt: old },
    ])
    await db.insert(mailingListSubscribers).values([
      { id: 'ml-stale', siteId: SITE, email: 'ml-stale@x.test', status: 'pending', createdAt: old },
      { id: 'ml-subscribed', siteId: SITE, email: 'ml-kept@x.test', status: 'subscribed', createdAt: old },
    ])
    await db.insert(sessions).values([
      { id: 'sess-old', userId, token: `t-${ulid()}`, expiresAt: '2020-01-01T00:00:00.000Z' },
      { id: 'sess-live', userId, token: `t-${ulid()}`, expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
    ])
    await db.insert(verifications).values({ id: 'ver-old', identifier: 'x', value: 'y', expiresAt: '2020-01-01T00:00:00.000Z' })

    const result = await pruneOldData()
    expect(result.prunedPendingRsvps).toBe(1)
    expect(result.prunedPendingSignups).toBe(1)
    expect(result.prunedSessions).toBe(1)
    expect(result.prunedVerifications).toBe(1)
    expect((await db.query.eventRsvps.findMany()).map(r => r.id).sort()).toEqual(['rsvp-confirmed', 'rsvp-fresh'])
    expect((await db.query.mailingListSubscribers.findMany()).map(r => r.id)).toEqual(['ml-subscribed'])
    expect((await db.query.sessions.findMany()).map(r => r.id)).toEqual(['sess-live'])
  })
})

describe('pruneOldData() intake answers held on bookings that never happened', () => {
  it('clears them on cancelled or past bookings, and keeps them on ones still waiting', async () => {
    const db = getCurrentTestDb()
    const typeId = await seedContentType(db, SITE, { slug: `event-${ulid()}`, name: 'Events', singularName: 'Event' })
    const eventId = await seedContentItem(db, SITE, typeId, { slug: `intake-event-${ulid()}`, title: 'Event' })
    const intake = { formId: 'f', data: { sign: 'X' } }
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString()
    const past = new Date(Date.now() - 86_400_000).toISOString()
    await db.insert(eventRsvps).values([
      { id: 'intake-cancelled', siteId: SITE, contentItemId: eventId, email: 'c@x.test', name: 'C', status: 'cancelled', startsAt: future, intake },
      { id: 'intake-past', siteId: SITE, contentItemId: eventId, email: 'p@x.test', name: 'P', status: 'waitlist', startsAt: past, intake },
      { id: 'intake-waiting', siteId: SITE, contentItemId: eventId, email: 'w@x.test', name: 'W', status: 'pending', startsAt: future, intake },
    ])

    const result = await pruneOldData()
    expect(result.clearedHeldIntake).toBe(2)
    const rows = await db.query.eventRsvps.findMany({ columns: { id: true, intake: true } })
    const held = Object.fromEntries(rows.filter(r => r.id.startsWith('intake-')).map(r => [r.id, r.intake]))
    expect(held).toEqual({ 'intake-cancelled': null, 'intake-past': null, 'intake-waiting': intake })
  })
})
