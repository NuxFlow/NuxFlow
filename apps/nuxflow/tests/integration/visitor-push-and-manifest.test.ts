/**
 * Integration tests for anonymous visitor push subscriptions, paginated large broadcasts,
 * and the dynamic PWA Web App Manifest for iOS Home Screen push.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { pushSubscriptions, siteSettings, visitorPushSubscriptions } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'

const rateLimit = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock('../../server/utils/rate-limit', () => ({ rateLimit }))

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { default: subscribeHandler } = await import('../../server/api/v1/push/subscribe.post')
const { default: unsubscribeHandler } = await import('../../server/api/v1/push/unsubscribe.delete')
const { default: statusHandler } = await import('../../server/api/v1/push/status.get')
const { default: subscribersHandler } = await import('../../server/api/v1/push/subscribers.get')
const { default: manifestHandler } = await import('../../server/routes/manifest.webmanifest.get')
const { broadcastPushToSite, generateVapidKeys } = await import('../../server/utils/webpush')

type Handler = (e: H3Event) => Promise<unknown>

const SITE = 'site-visitor-push'
let adminId: string
let memberId: string

function ev(opts: { userId?: string | null; body?: unknown; query?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: opts.userId ? { user: { id: opts.userId, name: 'U', email: 'u@push.test' } } : null,
    body: opts.body,
    query: opts.query,
  }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, name: 'Push Demo', domain: 'push-demo.test' })
  adminId = await seedUser(db, { name: 'Admin', email: 'admin@push.test' })
  memberId = await seedUser(db, { name: 'Member', email: 'member@push.test' })
  await seedRole(db, adminId, SITE, 'admin')
  await seedRole(db, memberId, SITE, 'member')

  const keys = await generateVapidKeys()
  await db.insert(siteSettings).values([
    { id: 'set-pub', siteId: SITE, key: 'push.vapid_public_key', value: keys.publicKey },
    { id: 'set-priv', siteId: SITE, key: 'push.vapid_private_key', value: keys.privateKey },
    { id: 'set-color', siteId: SITE, key: 'theme.primary_color', value: '#2563eb' },
  ])
})

afterAll(teardownTestDb)

beforeEach(async () => {
  const db = getCurrentTestDb()
  await db.delete(pushSubscriptions).where(eq(pushSubscriptions.siteId, SITE))
  await db.delete(visitorPushSubscriptions).where(eq(visitorPushSubscriptions.siteId, SITE))
})

describe('Visitor push notifications & iOS manifest', () => {
  it('serves a valid per-site PWA web app manifest for iOS push support', async () => {
    const manifest = await (manifestHandler as Handler)(ev()) as Record<string, unknown>
    expect(manifest).toMatchObject({
      name: 'Push Demo',
      display: 'standalone',
      start_url: '/',
      theme_color: '#2563eb',
    })
    expect(Array.isArray(manifest.icons)).toBe(true)
    // No favicon of its own: NuxFlow's PNG icons, which Android and iOS need for "Add to
    // Home Screen" (an SVG alone isn't enough).
    const icons = manifest.icons as Array<{ src: string; sizes: string }>
    expect(icons).toEqual(expect.arrayContaining([
      expect.objectContaining({ src: '/icon-192.png', sizes: '192x192' }),
      expect.objectContaining({ src: '/icon-512.png', sizes: '512x512' }),
    ]))
  })

  it('allows anonymous visitors to subscribe, check status, and unsubscribe, and counts them alongside signed-in subscribers', async () => {
    const visitorEndpoint = 'https://fcm.googleapis.com/fcm/send/anon-visitor-1'
    const memberEndpoint = 'https://fcm.googleapis.com/fcm/send/signed-in-member-1'

    await (subscribeHandler as Handler)(ev({
      body: { endpoint: visitorEndpoint, p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U', auth: 'tBHItJI5svbpez7KI4CCXg' },
    }))
    await (subscribeHandler as Handler)(ev({
      userId: memberId,
      body: { endpoint: memberEndpoint, p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U', auth: 'tBHItJI5svbpez7KI4CCXg' },
    }))

    const anonStatus = await (statusHandler as Handler)(ev({ query: { endpoint: visitorEndpoint } })) as { subscribed: boolean }
    expect(anonStatus.subscribed).toBe(true)

    const counts = await (subscribersHandler as Handler)(ev({ userId: adminId })) as { count: number; memberCount: number; visitorCount: number }
    expect(counts).toEqual({ count: 2, memberCount: 1, visitorCount: 1 })

    // Unsubscribe anonymous visitor
    await (unsubscribeHandler as Handler)(ev({ body: { endpoint: visitorEndpoint } }))
    const afterStatus = await (statusHandler as Handler)(ev({ query: { endpoint: visitorEndpoint } })) as { subscribed: boolean }
    expect(afterStatus.subscribed).toBe(false)
  })

  it('paginates large broadcasts across signed-in and visitor subscribers using nextCursor', async () => {
    const db = getCurrentTestDb()
    const validP256dh = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U'
    const validAuth = 'tBHItJI5svbpez7KI4CCXg'

    await db.insert(pushSubscriptions).values([
      { id: '01M001', siteId: SITE, userId: memberId, endpoint: 'https://fcm.googleapis.com/fcm/send/m1', p256dh: validP256dh, auth: validAuth },
      { id: '01M002', siteId: SITE, userId: memberId, endpoint: 'https://fcm.googleapis.com/fcm/send/m2', p256dh: validP256dh, auth: validAuth },
    ])
    await db.insert(visitorPushSubscriptions).values([
      { id: '01V001', siteId: SITE, endpoint: 'https://fcm.googleapis.com/fcm/send/v1', p256dh: validP256dh, auth: validAuth },
      { id: '01V002', siteId: SITE, endpoint: 'https://fcm.googleapis.com/fcm/send/v2', p256dh: validP256dh, auth: validAuth },
    ])

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 201 }))
    try {
      const batch1 = await broadcastPushToSite(ev({ userId: adminId }), { title: 'Hello', body: 'Batch 1' }, { batchLimit: 2 })
      expect(batch1.total).toBe(2)
      expect(batch1.delivered).toBe(2)
      expect(batch1.hasMore).toBe(true)
      expect(batch1.nextCursor).toBe('v:')

      const batch2 = await broadcastPushToSite(ev({ userId: adminId }), { title: 'Hello', body: 'Batch 2' }, { cursor: batch1.nextCursor, batchLimit: 2 })
      expect(batch2.total).toBe(2)
      expect(batch2.delivered).toBe(2)
      expect(batch2.hasMore).toBe(false)
      expect(batch2.nextCursor).toBeNull()
    }
    finally {
      fetchSpy.mockRestore()
    }
  })
})
