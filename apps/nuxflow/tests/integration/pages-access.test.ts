import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem, seedTier, seedSubscription } from '../helpers/seed'
import { tierCovers } from '../../shared/lib/membership-types'
import handler from '../../server/api/public/pages/[...slug].get'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const SITE = 'site-pages-01'
let typeId: string
let publicSlug: string
let membersSlug: string
let privateSlug: string
let tieredSlug: string
let tierId: string
let userId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()

  await seedSite(db, { id: SITE, domain: 'pages.localhost' })
  typeId = await seedContentType(db, SITE)
  userId = await seedUser(db, { email: 'reader@pages.test' })
  tierId = await seedTier(db, SITE, { name: 'Pro' })

  publicSlug = 'public-page'
  await seedContentItem(db, SITE, typeId, {
    slug: publicSlug,
    title: 'Public Page',
    visibility: 'public',
  })

  membersSlug = 'members-page'
  await seedContentItem(db, SITE, typeId, {
    slug: membersSlug,
    title: 'Members Page',
    visibility: 'members',
    settings: { access: 'members' },
  })

  privateSlug = 'private-page'
  await seedContentItem(db, SITE, typeId, {
    slug: privateSlug,
    title: 'Private Page',
    visibility: 'private',
  })

  tieredSlug = 'tiered-page'
  await seedContentItem(db, SITE, typeId, {
    slug: tieredSlug,
    title: 'Tiered Page',
    visibility: 'members',
    settings: { access: `tier:${tierId}` },
  })
})

afterAll(teardownTestDb)

type HandlerFn = (e: H3Event) => Promise<unknown>

function mkEvent(slug: string, session?: { user: { id: string; name: string; email: string } } | null) {
  return createMockEvent({
    siteId: SITE,
    params: { slug },
    session: session ?? null,
  }) as unknown as H3Event
}

describe('Public pages API — content gating', () => {
  it('returns a public page for anonymous visitors', async () => {
    const result = await (handler as HandlerFn)(mkEvent(publicSlug))
    expect(result).toMatchObject({ slug: publicSlug, title: 'Public Page' })
  })

  it('throws 404 for a non-existent slug', async () => {
    await expect(
      (handler as HandlerFn)(mkEvent('does-not-exist')),
    ).rejects.toMatchObject({ statusCode: 404 })
  })

  it('throws 402 for members-only content when visitor is not logged in', async () => {
    await expect(
      (handler as HandlerFn)(mkEvent(membersSlug, null)),
    ).rejects.toMatchObject({
      statusCode: 402,
      data: expect.objectContaining({ gated: true }),
    })
  })

  it('throws 402 for members-only content when logged-in user has no active subscription', async () => {
    const event = mkEvent(membersSlug, { user: { id: userId, name: 'Reader', email: 'reader@pages.test' } })
    await expect(
      (handler as HandlerFn)(event),
    ).rejects.toMatchObject({
      statusCode: 402,
      data: expect.objectContaining({ gated: true }),
    })
  })

  it('allows access to members-only content for a subscribed user', async () => {
    const db = getCurrentTestDb()
    await seedSubscription(db, SITE, userId, tierId, { status: 'active' })

    const event = mkEvent(membersSlug, { user: { id: userId, name: 'Reader', email: 'reader@pages.test' } })
    const result = await (handler as HandlerFn)(event)
    expect(result).toMatchObject({ slug: membersSlug })
  })

  it('throws 404 with private/noindex headers for private content (never accessible via public API)', async () => {
    const event = mkEvent(privateSlug)
    await expect(
      (handler as HandlerFn)(event),
    ).rejects.toMatchObject({ statusCode: 404 })
    const headers = (event as unknown as { _responseHeaders: Record<string, string> })._responseHeaders
    expect(headers['Cache-Control']).toBe('private, no-store')
    expect(headers['X-Robots-Tag']).toBe('noindex, nofollow')
  })

  it('includes available tiers in the 402 response data', async () => {
    try {
      await (handler as HandlerFn)(mkEvent(tieredSlug, null))
      expect.fail('Expected 402')
    } catch (err) {
      const e = err as { statusCode: number; data: { tiers: unknown[] } }
      expect(e.statusCode).toBe(402)
      expect(Array.isArray(e.data.tiers)).toBe(true)
    }
  })

  it('sets Cache-Control: public for public pages', async () => {
    const event = mkEvent(publicSlug)
    await (handler as HandlerFn)(event)
    const headers = (event as unknown as { _responseHeaders: Record<string, string> })._responseHeaders
    expect(headers['Cache-Control']).toBe('public, max-age=3600, stale-while-revalidate=86400')
  })

  it('sets Cache-Control: private for members-only pages accessed by a valid subscriber', async () => {
    // userId already has an active subscription from the 'allows access' test above
    const event = mkEvent(membersSlug, { user: { id: userId, name: 'Reader', email: 'reader@pages.test' } })
    await (handler as HandlerFn)(event)
    const headers = (event as unknown as { _responseHeaders: Record<string, string> })._responseHeaders
    expect(headers['Cache-Control']).toBe('private, no-store')
  })
})

describe('Public pages API — who gets past a members gate', () => {
  const as = (id: string) => ({ user: { id, name: 'U', email: `${id}@pages.test` } })

  it("lets the site's own team see members-only pages without a subscription", async () => {
    const editor = await seedUser(getCurrentTestDb(), { email: 'editor@pages.test' })
    await seedRole(getCurrentTestDb(), editor, SITE, 'editor')
    await expect((handler as HandlerFn)(mkEvent(membersSlug, as(editor)))).resolves.toMatchObject({ slug: membersSlug })
  })

  it('lets a member on a dearer tier into a page for a cheaper one, not the other way round', async () => {
    const db = getCurrentTestDb()
    const cheap = await seedTier(db, SITE, { name: 'Basic', price: 500 })
    const dear = await seedTier(db, SITE, { name: 'Gold', price: 2000 })
    await seedContentItem(db, SITE, typeId, { slug: 'basic-page', title: 'Basic', visibility: 'members', settings: { access: `tier:${cheap}` } })
    await seedContentItem(db, SITE, typeId, { slug: 'gold-page', title: 'Gold', visibility: 'members', settings: { access: `tier:${dear}` } })
    const goldMember = await seedUser(db, { email: 'gold@pages.test' })
    const basicMember = await seedUser(db, { email: 'basic@pages.test' })
    await seedSubscription(db, SITE, goldMember, dear, { status: 'active' })
    await seedSubscription(db, SITE, basicMember, cheap, { status: 'active' })

    await expect((handler as HandlerFn)(mkEvent('basic-page', as(goldMember)))).resolves.toMatchObject({ slug: 'basic-page' })
    await expect((handler as HandlerFn)(mkEvent('gold-page', as(basicMember)))).rejects.toMatchObject({
      statusCode: 402,
      data: expect.objectContaining({ reason: 'tier' }),
    })
  })

  it('never offers an archived tier on the paywall', async () => {
    const db = getCurrentTestDb()
    await seedTier(db, SITE, { name: 'Retired', isActive: false })
    try {
      await (handler as HandlerFn)(mkEvent(membersSlug, null))
      expect.fail('Expected 402')
    }
    catch (err) {
      const names = (err as { data: { tiers: { name: string }[] } }).data.tiers.map(t => t.name)
      expect(names).not.toContain('Retired')
    }
  })

  it('tierCovers blocks equal-price distinct tiers and prevents one_time tiers from unlocking other tiers', () => {
    expect(tierCovers({ id: 't1', price: 2000, interval: 'month' }, { id: 't2', price: 2000, interval: 'month' })).toBe(false)
    expect(tierCovers({ id: 't1', price: 2000, interval: 'month' }, { id: 't1', price: 2000, interval: 'month' })).toBe(true)
    expect(tierCovers({ id: 'once', price: 5000, interval: 'one_time' }, { id: 't2', price: 500, interval: 'month' })).toBe(false)
    expect(tierCovers({ id: 'once', price: 5000, interval: 'one_time' }, { id: 'once', price: 5000, interval: 'one_time' })).toBe(true)
  })

  it('includes requiredTier and private/noindex headers on 402 paywall for logged-out visitors', async () => {
    const event = mkEvent(tieredSlug, null)
    try {
      await (handler as HandlerFn)(event)
      expect.fail('Expected 402')
    }
    catch (err) {
      const e = err as { statusCode: number; data: { requiredTier: string | null } }
      expect(e.statusCode).toBe(402)
      expect(e.data.requiredTier).toBe(tierId)
    }
    const headers = (event as unknown as { _responseHeaders: Record<string, string> })._responseHeaders
    expect(headers['Cache-Control']).toBe('private, no-store')
    expect(headers['X-Robots-Tag']).toBe('noindex, nofollow')
  })

  it('grants access when user has an active subscription alongside a newer cancelled one', async () => {
    const db = getCurrentTestDb()
    const multiSubUser = await seedUser(db, { email: 'multisub@pages.test' })
    await seedSubscription(db, SITE, multiSubUser, tierId, { status: 'active' })
    await seedSubscription(db, SITE, multiSubUser, tierId, { status: 'cancelled' })
    await expect((handler as HandlerFn)(mkEvent(membersSlug, as(multiSubUser)))).resolves.toMatchObject({ slug: membersSlug })
  })

  it('enforces source item members gate on a translated page', async () => {
    const db = getCurrentTestDb()
    const sourceId = await seedContentItem(db, SITE, typeId, {
      slug: 'gated-src-en',
      title: 'Gated Source',
      visibility: 'members',
      settings: { access: 'members' },
      locale: 'en',
    })
    await seedContentItem(db, SITE, typeId, {
      slug: 'gated-src-fr',
      title: 'Gated Translation',
      visibility: 'public',
      locale: 'fr',
      sourceItemId: sourceId,
    })
    await expect((handler as HandlerFn)(mkEvent('gated-src-fr', null))).rejects.toMatchObject({
      statusCode: 402,
      data: expect.objectContaining({ gated: true }),
    })
  })
})
