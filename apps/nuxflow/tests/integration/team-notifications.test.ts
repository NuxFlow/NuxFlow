/**
 * Notices the team gets that didn't exist before the 2026-11-22 audit (theme B): the review
 * workflow (content.review / content.reviewed) and membership changes (membership.change),
 * each sent once per real change.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { notifications } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { notifyReviewChange } = await import('../../server/utils/review-notify')
const { upsertSubscriptionFromWebhook, cancelSubscriptionFromWebhook } = await import('../../server/utils/payments/webhook-sync')

const SITE = 'site-team-notify'
let adminId: string
let editorId: string
let authorId: string
let memberId: string

const ev = () => createMockEvent({ siteId: SITE }) as unknown as H3Event

async function noticesFor(userId: string, type: string) {
  return getCurrentTestDb().query.notifications.findMany({ where: and(eq(notifications.userId, userId), eq(notifications.type, type), eq(notifications.siteId, SITE)) })
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'team-notify.localhost' })
  adminId = await seedUser(db, { name: 'Ada Admin', email: 'admin@team.test' })
  editorId = await seedUser(db, { name: 'Ed Editor', email: 'editor@team.test' })
  authorId = await seedUser(db, { name: 'Al Author', email: 'author@team.test' })
  memberId = await seedUser(db, { name: 'Mo Member', email: 'member@team.test' })
  await seedRole(db, adminId, SITE, 'admin')
  await seedRole(db, editorId, SITE, 'editor')
  await seedRole(db, authorId, SITE, 'author')
  await seedRole(db, memberId, SITE, 'member')
})
afterAll(teardownTestDb)

describe('review workflow notices', () => {
  const item = { id: 'item-review-1', title: 'Spring menu', authorId: '' }

  it('tells editors (not the author who sent it) that something is waiting for review', async () => {
    item.authorId = authorId
    await notifyReviewChange(ev(), SITE, { ...item, status: 'draft' }, { ...item, status: 'review' }, authorId)
    expect(await noticesFor(editorId, 'content.review')).toHaveLength(1)
    expect(await noticesFor(adminId, 'content.review')).toHaveLength(1)
    expect(await noticesFor(authorId, 'content.review')).toHaveLength(0)
    expect((await noticesFor(editorId, 'content.review'))[0]!.body).toContain('Al Author')
  })

  it('tells the author when an editor publishes it or sends it back', async () => {
    await notifyReviewChange(ev(), SITE, { ...item, status: 'review' }, { ...item, status: 'published' }, editorId)
    await notifyReviewChange(ev(), SITE, { ...item, status: 'review' }, { ...item, status: 'draft' }, editorId)
    const notices = await noticesFor(authorId, 'content.reviewed')
    expect(notices.map(n => n.title).sort()).toEqual(['Published', 'Sent back to you'])
  })

  it('says nothing when the status did not change, or the author moved it themselves', async () => {
    const before = (await noticesFor(authorId, 'content.reviewed')).length
    await notifyReviewChange(ev(), SITE, { ...item, status: 'review' }, { ...item, status: 'review' }, editorId)
    await notifyReviewChange(ev(), SITE, { ...item, status: 'review' }, { ...item, status: 'draft' }, authorId)
    expect(await noticesFor(authorId, 'content.reviewed')).toHaveLength(before)
  })
})

describe('membership notices', () => {
  const sub = { provider: 'stripe' as const, userId: '', providerSubscriptionId: 'sub_team_1', providerCustomerId: 'cus_1', pushOnActivation: false }

  it('tells admins once when someone joins, even if the webhook is delivered twice', async () => {
    sub.userId = memberId
    await upsertSubscriptionFromWebhook(ev(), { ...sub, status: 'active' })
    await upsertSubscriptionFromWebhook(ev(), { ...sub, status: 'active' })
    const notices = await noticesFor(adminId, 'membership.change')
    expect(notices.map(n => n.title)).toEqual(['New member'])
    expect(notices[0]!.body).toContain('member@team.test')
    expect(await noticesFor(editorId, 'membership.change')).toHaveLength(0)
  })

  it('tells admins when a payment fails, and when the membership ends', async () => {
    await upsertSubscriptionFromWebhook(ev(), { ...sub, status: 'past_due' })
    await upsertSubscriptionFromWebhook(ev(), { ...sub, status: 'past_due' })
    await cancelSubscriptionFromWebhook(ev(), { provider: 'stripe', providerSubscriptionId: 'sub_team_1' })
    await cancelSubscriptionFromWebhook(ev(), { provider: 'stripe', providerSubscriptionId: 'sub_team_1' })
    const titles = (await noticesFor(adminId, 'membership.change')).map(n => n.title).sort()
    expect(titles).toEqual(['Membership ended', 'Membership payment failed', 'New member'])
  })
})
