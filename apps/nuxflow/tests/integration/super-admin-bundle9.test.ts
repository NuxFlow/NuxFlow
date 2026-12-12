import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { auditLogs, sessions, siteSessions, sites } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedRole, seedSite, seedUser } from '../helpers/seed'
import dbStatsHandler from '../../server/api/v1/admin/db-stats.get'
import emailUsageHandler from '../../server/api/v1/admin/email-usage.get'
import impersonateHandler from '../../server/api/v1/admin/sites/[id]/impersonate.post'
import redeemHandler from '../../server/routes/_nuxflow/auth/impersonate.get'
import exitHandler from '../../server/routes/_nuxflow/auth/exit-impersonation.post'
import { consumeSiteAuthCode, IMPERSONATION_SESSION_TTL_MS, siteSessionCookieName } from '../../server/utils/site-auth'
import { sha256Hex } from '../../server/utils/buffer'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

vi.mock('../../server/utils/d1-stats', () => ({
  D1_PAID_PLAN_SIZE_CAP_BYTES: 10 * 1024 * 1024 * 1024,
  getD1SizeStats: vi.fn().mockResolvedValue({
    approxDatabaseSizeBytes: 1200,
    sites: [{
      siteId: 'site-b9-primary',
      siteName: 'Primary',
      siteDomain: 'primary-b9.localhost',
      contentItemCount: 1,
      contentBytes: 1000,
      revisionCount: 0,
      revisionBytes: 0,
      mediaCount: 1,
      mediaBytes: 200,
      storageProvider: 'r2',
      approxTotalBytes: 1200,
    }],
  }),
}))

const PRIMARY = 'site-b9-primary'
const CUSTOMER_SITE = 'site-b9-customer'
const SUPER_SITE = 'site-b9-super'
let superAdminId: string
let customerAdminId: string
let otherSuperAdminId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()

  await seedSite(db, { id: PRIMARY, domain: 'primary-b9.localhost', name: 'Primary' })
  await seedSite(db, { id: CUSTOMER_SITE, domain: 'cust-b9.localhost', name: 'Customer Site' })
  await seedSite(db, { id: SUPER_SITE, domain: 'super-b9.localhost', name: 'Super Site' })

  superAdminId = await seedUser(db, { name: 'Operator', email: 'op@b9.test' })
  customerAdminId = await seedUser(db, { name: 'Alice', email: 'alice@b9.test' })
  otherSuperAdminId = await seedUser(db, { name: 'Other Op', email: 'op2@b9.test' })

  await seedRole(db, superAdminId, PRIMARY, 'super_admin')
  await seedRole(db, customerAdminId, CUSTOMER_SITE, 'admin')
  await seedRole(db, otherSuperAdminId, SUPER_SITE, 'admin')
  await seedRole(db, otherSuperAdminId, PRIMARY, 'super_admin')

  await db.insert(sessions).values({
    id: 'sess-op-b9',
    token: 'tok-op-b9',
    userId: superAdminId,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  })
})

afterAll(teardownTestDb)

type HandlerFn = (e: H3Event) => Promise<unknown>

function mkEvent(opts: { params?: Record<string, string>; query?: Record<string, string>; env?: Record<string, unknown> } = {}) {
  const ev = createMockEvent({
    siteId: PRIMARY,
    session: { user: { id: superAdminId, name: 'Operator', email: 'op@b9.test' } },
    params: opts.params,
    query: opts.query,
  }) as unknown as H3Event & { context: Record<string, unknown> }
  if (opts.env) {
    ev.context.cloudflare = { env: opts.env }
  }
  return ev
}

describe('Super Admin pools aggregation (Database & Email log)', () => {
  it('merges db-stats across member pools and reports unreachable pools', async () => {
    const env = {
      POOL_ALPHA: {
        dbStats: vi.fn().mockResolvedValue({
          approxDatabaseSizeBytes: 5000,
          sites: [{
            siteId: 'pool-site-1',
            siteName: 'Alpha Shop',
            siteDomain: 'alpha.example.com',
            contentItemCount: 3,
            contentBytes: 3000,
            revisionCount: 1,
            revisionBytes: 500,
            mediaCount: 2,
            mediaBytes: 1500,
            storageProvider: 'r2',
            approxTotalBytes: 5000,
          }],
        }),
      },
      POOL_BROKEN: {
        dbStats: vi.fn().mockRejectedValue(new Error('pool offline')),
      },
    }

    const res = await (dbStatsHandler as HandlerFn)(mkEvent({ env })) as {
      approxDatabaseSizeBytes: number
      sites: Array<{ siteId: string; poolId?: string | null }>
      poolErrors?: Array<{ pool: string; error: string }>
    }

    expect(res.sites.some(s => s.siteId === 'pool-site-1' && s.poolId === 'alpha')).toBe(true)
    expect(res.approxDatabaseSizeBytes).toBeGreaterThanOrEqual(5000)
    expect(res.poolErrors).toEqual([{ pool: 'broken', error: 'pool offline' }])
  })

  it('merges email-usage across member pools and sorts logs chronologically', async () => {
    const env = {
      POOL_BETA: {
        emailUsage: vi.fn().mockResolvedValue({
          sites: [{
            siteId: 'pool-site-2',
            siteName: 'Beta Blog',
            domain: 'beta.example.com',
            sent30d: 12,
            failed30d: 1,
            sent24h: 2,
            cloudflare30d: 12,
          }],
          recentFailures: [{
            id: 'fail-pool-1',
            siteName: 'Beta Blog',
            toAddress: 'bob@example.com',
            subject: 'Welcome',
            category: 'auth',
            provider: 'cloudflare',
            error: 'bounced',
            createdAt: '2026-11-26 12:00:00',
          }],
          logs: [{
            id: 'log-pool-1',
            siteId: 'pool-site-2',
            siteName: 'Beta Blog',
            toAddress: 'bob@example.com',
            subject: 'Welcome',
            category: 'auth',
            provider: 'cloudflare',
            status: 'sent',
            error: null,
            createdAt: '2026-11-26 12:05:00',
          }],
          total: 1,
        }),
      },
    }

    const res = await (emailUsageHandler as HandlerFn)(mkEvent({ env })) as {
      sites: Array<{ siteId: string | null; poolId?: string | null; sent30d: number }>
      logs: Array<{ id: string; poolId?: string | null }>
      total: number
    }

    expect(res.sites.some(s => s.siteId === 'pool-site-2' && s.poolId === 'beta' && s.sent30d === 12)).toBe(true)
    expect(res.logs.some(l => l.id === 'log-pool-1' && l.poolId === 'beta')).toBe(true)
    expect(res.total).toBeGreaterThanOrEqual(1)
  })
})

describe('POST /api/v1/admin/sites/:id/impersonate', () => {
  it('issues a single-use sign-in code for a customer admin and records an audit log', async () => {
    const res = await (impersonateHandler as HandlerFn)(mkEvent({ params: { id: CUSTOMER_SITE } })) as {
      url: string
      targetUser: { id: string; email: string }
    }

    expect(res.targetUser.id).toBe(customerAdminId)
    expect(res.url).toContain('cust-b9.localhost/_nuxflow/auth/impersonate?code=')
    const code = new URL(res.url).searchParams.get('code')!
    const db = getCurrentTestDb()

    // Consuming the code succeeds once and fails on replay.
    const grant = await consumeSiteAuthCode(db, code, CUSTOMER_SITE, 'impersonate:cust-b9.localhost')
    expect(grant?.userId).toBe(customerAdminId)
    expect(grant?.parentSessionId).toBe('sess-op-b9')
    expect(await consumeSiteAuthCode(db, code, CUSTOMER_SITE, 'impersonate:cust-b9.localhost')).toBeNull()

    // Audit log recorded.
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, CUSTOMER_SITE))
    expect(logs.some(l => l.action === 'impersonate' && l.userId === superAdminId)).toBe(true)
  })

  it('refuses to impersonate another super_admin account', async () => {
    await expect(
      (impersonateHandler as HandlerFn)(mkEvent({ params: { id: SUPER_SITE } })),
    ).rejects.toMatchObject({ statusCode: 403 })
  })
})

describe('GET /_nuxflow/auth/impersonate (redeeming the code on the customer site)', () => {
  async function issueCode(): Promise<string> {
    const res = await (impersonateHandler as HandlerFn)(mkEvent({ params: { id: CUSTOMER_SITE } })) as { url: string }
    return new URL(res.url).searchParams.get('code')!
  }

  function onCustomerSite(query: Record<string, string> = {}) {
    return createMockEvent({ siteId: CUSTOMER_SITE, headers: { host: 'cust-b9.localhost' }, query })
  }

  it('creates a 60-minute site session marked as impersonated and redirects to /admin', async () => {
    const code = await issueCode()
    const ev = onCustomerSite({ code })
    await (redeemHandler as HandlerFn)(ev as unknown as H3Event)

    expect(ev._redirect).toEqual({ url: '/admin', code: 302 })
    const token = ev._cookies[siteSessionCookieName()]
    expect(token).toBeTruthy()

    const db = getCurrentTestDb()
    const rows = await db.select().from(siteSessions).where(eq(siteSessions.siteId, CUSTOMER_SITE))
    const row = rows.at(-1)!
    expect(row.userId).toBe(customerAdminId)
    expect(row.impersonatedBy).toBe(superAdminId)
    expect(row.parentSessionId).toBe('sess-op-b9')
    const ttl = new Date(row.expiresAt).getTime() - Date.now()
    expect(ttl).toBeLessThanOrEqual(IMPERSONATION_SESSION_TTL_MS)
    expect(ttl).toBeGreaterThan(IMPERSONATION_SESSION_TTL_MS - 60_000)
  })

  it('shows the expired page (400, no session) when the code is replayed', async () => {
    const code = await issueCode()
    await (redeemHandler as HandlerFn)(onCustomerSite({ code }) as unknown as H3Event)

    const replay = onCustomerSite({ code })
    const html = await (redeemHandler as HandlerFn)(replay as unknown as H3Event)
    expect(replay._status).toBe(400)
    expect(String(html)).toContain('Sign-in link expired')
    expect(replay._redirect).toBeUndefined()
    expect(replay._cookies[siteSessionCookieName()]).toBeUndefined()
  })

  it('refuses a code issued for a different site', async () => {
    const code = await issueCode()
    const ev = createMockEvent({ siteId: PRIMARY, headers: { host: 'primary-b9.localhost' }, query: { code } })
    await (redeemHandler as HandlerFn)(ev as unknown as H3Event)
    expect(ev._status).toBe(400)
    expect(ev._cookies[siteSessionCookieName()]).toBeUndefined()
  })

  it('rejects a request with no code', async () => {
    await expect((redeemHandler as HandlerFn)(onCustomerSite() as unknown as H3Event))
      .rejects.toMatchObject({ statusCode: 400 })
  })
})

describe('POST /_nuxflow/auth/exit-impersonation', () => {
  async function impersonatedSession(): Promise<string> {
    const res = await (impersonateHandler as HandlerFn)(mkEvent({ params: { id: CUSTOMER_SITE } })) as { url: string }
    const code = new URL(res.url).searchParams.get('code')!
    const ev = createMockEvent({ siteId: CUSTOMER_SITE, headers: { host: 'cust-b9.localhost' }, query: { code } })
    await (redeemHandler as HandlerFn)(ev as unknown as H3Event)
    return ev._cookies[siteSessionCookieName()]!
  }

  it('refuses a cross-site post (no CSRF middleware outside /api)', async () => {
    const token = await impersonatedSession()
    const ev = createMockEvent({
      siteId: CUSTOMER_SITE,
      method: 'POST',
      headers: { 'host': 'cust-b9.localhost', 'sec-fetch-site': 'cross-site' },
      cookies: { [siteSessionCookieName()]: token },
    })
    await expect((exitHandler as HandlerFn)(ev as unknown as H3Event)).rejects.toMatchObject({ statusCode: 403 })

    const db = getCurrentTestDb()
    const rows = await db.select().from(siteSessions).where(eq(siteSessions.tokenHash, await sha256Hex(token)))
    expect(rows).toHaveLength(1)
  })

  it('ends only the impersonated site session, keeping the operator signed in', async () => {
    const token = await impersonatedSession()
    const ev = createMockEvent({
      siteId: CUSTOMER_SITE,
      method: 'POST',
      headers: { 'host': 'cust-b9.localhost', 'sec-fetch-site': 'same-origin' },
      cookies: { [siteSessionCookieName()]: token },
    })
    const res = await (exitHandler as HandlerFn)(ev as unknown as H3Event)
    expect(res).toEqual({ ok: true, redirectUrl: '/admin/super/sites' })

    const db = getCurrentTestDb()
    expect(await db.select().from(siteSessions).where(eq(siteSessions.tokenHash, await sha256Hex(token)))).toHaveLength(0)
    expect(await db.select().from(sessions).where(eq(sessions.id, 'sess-op-b9'))).toHaveLength(1)
  })

  it('sends the operator back to Super Admin on the primary site, never the accounts origin', async () => {
    const db = getCurrentTestDb()
    await db.update(sites).set({ isPrimary: true }).where(eq(sites.id, PRIMARY))
    try {
      const token = await impersonatedSession()
      const ev = createMockEvent({
        siteId: CUSTOMER_SITE,
        method: 'POST',
        headers: { 'host': 'cust-b9.localhost', 'sec-fetch-site': 'same-origin' },
        cookies: { [siteSessionCookieName()]: token },
      })
      const res = await (exitHandler as HandlerFn)(ev as unknown as H3Event) as { redirectUrl: string }
      expect(new URL(res.redirectUrl).host).toBe('primary-b9.localhost')
      expect(new URL(res.redirectUrl).pathname).toBe('/admin/super/sites')
    }
    finally {
      await db.update(sites).set({ isPrimary: false }).where(eq(sites.id, PRIMARY))
    }
  })
})
