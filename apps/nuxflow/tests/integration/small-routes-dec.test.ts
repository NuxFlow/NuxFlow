/**
 * Small routes added late Nov / early Dec 2026 that had no test of their own:
 * Super Admin → Pools capacity, the account "resend verification email" button, and the
 * CORS headers on the public read API.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { auditLogs, siteSettings, users } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedRole, seedSite, seedUser } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
vi.mock('../../server/utils/rate-limit', () => ({ rateLimit: vi.fn().mockResolvedValue(undefined) }))
const sendVerificationEmail = vi.fn(async () => ({}))
vi.mock('../../server/utils/better-auth', () => ({
  getOrCreateBetterAuth: async () => ({ api: { sendVerificationEmail } }),
  clearBetterAuthCache: () => {},
}))

const { clearHostingPlatformCache, HOSTING_PLATFORM_SETTING_KEY } = await import('../../server/utils/hosting-platform')
const { getPoolCapacityConfig, POOL_CAPACITY_SETTING_KEY } = await import('../../server/utils/pools')
const { default: capacityHandler } = await import('../../server/api/v1/admin/pools/capacity.post')
const { default: resendHandler } = await import('../../server/api/v1/account/resend-verification.post')
const { default: corsMiddleware } = await import('../../server/middleware/03.public-cors')

type Handler = (e: H3Event) => Promise<unknown> | unknown

const PRIMARY = 'site-small-primary'
const TENANT = 'site-small-tenant'
let operatorId: string
let tenantAdminId: string
let unverifiedId: string
let verifiedId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: PRIMARY, domain: 'platform.small.test', isPrimary: true })
  await seedSite(db, { id: TENANT, domain: 'tenant.small.test' })
  operatorId = await seedUser(db, { name: 'Op', email: 'op@small.test' })
  tenantAdminId = await seedUser(db, { name: 'Ta', email: 'ta@small.test' })
  unverifiedId = await seedUser(db, { name: 'Un', email: 'un@small.test', emailVerified: false })
  verifiedId = await seedUser(db, { name: 'Ve', email: 've@small.test', emailVerified: true })
  await seedRole(db, operatorId, PRIMARY, 'super_admin')
  await seedRole(db, tenantAdminId, TENANT, 'admin')
  await db.insert(siteSettings).values({ id: 'small-hosting-on', siteId: PRIMARY, key: HOSTING_PLATFORM_SETTING_KEY, value: true })
  clearHostingPlatformCache()
})

afterAll(teardownTestDb)

function asUser(userId: string, siteId: string | undefined, opts: Parameters<typeof createMockEvent>[0] = {}): H3Event {
  return createMockEvent({ siteId, method: 'POST', session: { user: { id: userId, name: 'U', email: 'u@small.test' } }, ...opts }) as unknown as H3Event
}

describe('POST /api/v1/admin/pools/capacity', () => {
  it('is for the platform operator only', async () => {
    await expect((capacityHandler as Handler)(asUser(tenantAdminId, TENANT, { body: { poolId: 'eu1', maxSites: 5 } })))
      .rejects.toMatchObject({ statusCode: 403 })
  })

  it('saves a limit, then a draining flag without losing the limit, and audits on the primary site', async () => {
    const db = getCurrentTestDb()
    await (capacityHandler as Handler)(asUser(operatorId, PRIMARY, { body: { poolId: 'eu1', maxSites: 50 } }))
    const res = await (capacityHandler as Handler)(asUser(operatorId, PRIMARY, { body: { poolId: 'eu1', draining: true } })) as { capacity: Record<string, unknown> }
    expect(res.capacity.eu1).toEqual({ maxSites: 50, draining: true })
    expect(await getPoolCapacityConfig(db)).toEqual({ eu1: { maxSites: 50, draining: true } })

    await (capacityHandler as Handler)(asUser(operatorId, PRIMARY, { body: { poolId: 'eu1', maxSites: null } }))
    expect((await getPoolCapacityConfig(db)).eu1).toEqual({ maxSites: null, draining: true })

    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.resource, 'pool'), eq(auditLogs.resourceId, 'eu1')))
    expect(logs).toHaveLength(3)
    expect(logs.every(l => l.siteId === PRIMARY)).toBe(true)
  })

  it('rejects a silly limit', async () => {
    await expect((capacityHandler as Handler)(asUser(operatorId, PRIMARY, { body: { poolId: 'eu1', maxSites: 0 } })))
      .rejects.toMatchObject({ statusCode: 422 })
  })

  it('404s while hosting is switched off', async () => {
    const db = getCurrentTestDb()
    await db.update(siteSettings).set({ value: false }).where(eq(siteSettings.id, 'small-hosting-on'))
    clearHostingPlatformCache()
    try {
      await expect((capacityHandler as Handler)(asUser(operatorId, PRIMARY, { body: { poolId: 'eu1', maxSites: 5 } })))
        .rejects.toMatchObject({ statusCode: 404 })
      const [row] = await db.select().from(siteSettings).where(eq(siteSettings.key, POOL_CAPACITY_SETTING_KEY))
      expect((row?.value as Record<string, { maxSites: number | null }>).eu1?.maxSites).toBeNull()
    }
    finally {
      await db.update(siteSettings).set({ value: true }).where(eq(siteSettings.id, 'small-hosting-on'))
      clearHostingPlatformCache()
    }
  })
})

describe('POST /api/v1/account/resend-verification', () => {
  it('sends the link to the signed-in account’s own address', async () => {
    sendVerificationEmail.mockClear()
    const res = await (resendHandler as Handler)(asUser(unverifiedId, undefined))
    expect(res).toEqual({ success: true, alreadyVerified: false })
    expect(sendVerificationEmail).toHaveBeenCalledWith({ body: { email: 'un@small.test', callbackURL: '/account?verified=1' } })
  })

  it('sends nothing for an address that is already verified', async () => {
    sendVerificationEmail.mockClear()
    expect(await (resendHandler as Handler)(asUser(verifiedId, undefined))).toEqual({ success: true, alreadyVerified: true })
    expect(sendVerificationEmail).not.toHaveBeenCalled()
  })

  it('needs a session', async () => {
    await expect((resendHandler as Handler)(createMockEvent({ method: 'POST' }) as unknown as H3Event)).rejects.toMatchObject({ statusCode: 401 })
  })

  it('reads the address from the account, not the request', async () => {
    sendVerificationEmail.mockClear()
    await getCurrentTestDb().update(users).set({ email: 'un2@small.test' }).where(eq(users.id, unverifiedId))
    await (resendHandler as Handler)(asUser(unverifiedId, undefined, { body: { email: 'victim@elsewhere.test' } }))
    expect(sendVerificationEmail).toHaveBeenCalledWith({ body: { email: 'un2@small.test', callbackURL: '/account?verified=1' } })
  })
})

describe('03.public-cors middleware', () => {
  function headersOf(e: { _responseHeaders: Record<string, string | string[]> }) {
    return Object.fromEntries(Object.entries(e._responseHeaders).map(([k, v]) => [k.toLowerCase(), v]))
  }

  it('lets any origin read /api/public, read-only and without credentials', async () => {
    const e = createMockEvent({ path: '/api/public/posts?page=2', headers: { host: 'site.test' } })
    const out = await (corsMiddleware as Handler)(e as unknown as H3Event)
    expect(out).toBeUndefined()
    const h = headersOf(e)
    expect(h['access-control-allow-origin']).toBe('*')
    expect(h['access-control-allow-methods']).toBe('GET, HEAD, OPTIONS')
    expect(h['access-control-allow-credentials']).toBeUndefined()
  })

  it('answers a preflight with 204', async () => {
    const e = createMockEvent({ path: '/api/public/site', method: 'OPTIONS', headers: { host: 'site.test' } })
    // The middleware reads h3's `event.method`; the mock only carries `_method`.
    Object.assign(e, { method: 'OPTIONS' })
    expect(await (corsMiddleware as Handler)(e as unknown as H3Event)).toBe('')
    expect(e._status).toBe(204)
  })

  it.each(['/api/v1/content', '/api/publicity', '/admin', '/api/accounts/sites'])('adds nothing on %s', async (path) => {
    const e = createMockEvent({ path, headers: { host: 'site.test' } })
    await (corsMiddleware as Handler)(e as unknown as H3Event)
    expect(headersOf(e)['access-control-allow-origin']).toBeUndefined()
  })
})
