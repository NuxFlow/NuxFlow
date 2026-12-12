/**
 * Integration tests for server/middleware/02.multi-site.ts — resolves the current site
 * from the Host header, sets event.context.{siteId, siteStatus, setupCompleted}, handles
 * maintenance mode, suspended-site blocking, and the single-site fallback.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedSetting, seedContentType, seedContentItem } from '../helpers/seed'
import { sites, siteSettings } from '@nuxflow/db/schema'
import { eq } from 'drizzle-orm'
import multiSiteMiddleware from '../../server/middleware/02.multi-site'
import { clearSiteCache } from '../../server/utils/site-resolution'
import { clearHostingPlatformCache } from '../../server/utils/hosting-platform'
import setupStatusHandler from '../../server/api/v1/setup/status.get'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const SITE_A = 'site-mw-a'
const SITE_B = 'site-mw-maint'
const SITE_C = 'site-mw-suspended'

type MiddlewareFn = (e: H3Event) => Promise<unknown>

/** A request to `path` on `host` (the middleware reads the path through getRequestURL()). */
function mkSiteEvent(opts: { host?: string; path?: string } = {}) {
  return createMockEvent({
    headers: opts.host ? { host: opts.host } : {},
    path: opts.path ?? '/',
  }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()

  await seedSite(db, { id: SITE_A, domain: 'site-a.localhost', status: 'active', setupCompleted: true })
  await seedSite(db, { id: SITE_B, domain: 'site-b.localhost', status: 'maintenance', setupCompleted: true })
  await seedSite(db, { id: SITE_C, domain: 'site-c.localhost', status: 'suspended', setupCompleted: true })
})

afterAll(teardownTestDb)

describe('02.multi-site middleware', () => {
  it('resolves siteId from the Host header (exact domain match)', async () => {
    const event = mkSiteEvent({ host: 'site-a.localhost', path: '/some-page' })
    await (multiSiteMiddleware as MiddlewareFn)(event)
    expect((event as unknown as { context: { siteId: string } }).context.siteId).toBe(SITE_A)
  })

  it('sets siteStatus and setupCompleted alongside siteId', async () => {
    const event = mkSiteEvent({ host: 'site-a.localhost', path: '/' })
    await (multiSiteMiddleware as MiddlewareFn)(event)
    const ctx = (event as unknown as { context: Record<string, unknown> }).context
    expect(ctx.siteStatus).toBe('active')
    expect(ctx.setupCompleted).toBe(true)
  })

  it('sets siteId to null when the host does not match and multiple sites exist', async () => {
    const event = mkSiteEvent({ host: 'completely-unknown.host', path: '/' })
    await (multiSiteMiddleware as MiddlewareFn)(event)
    const ctx = (event as unknown as { context: Record<string, unknown> }).context

    // Several sites exist → no fallback → null
    expect(ctx.siteId).toBeNull()
  })

  it('serves a 404 "Site not found" page (not the setup wizard) for a host no site uses', async () => {
    const event = mkSiteEvent({ host: 'www.unknown.localhost', path: '/' })
    const result = await (multiSiteMiddleware as MiddlewareFn)(event) as string

    expect(typeof result).toBe('string')
    expect(result).toContain('Site not found')
    expect((event as unknown as { _status: number })._status).toBe(404)
  })

  it('answers API requests on an unknown host with a JSON 404', async () => {
    const event = mkSiteEvent({ host: 'www.unknown.localhost', path: '/api/public/site' })
    const result = await (multiSiteMiddleware as MiddlewareFn)(event)
    expect(result).toMatchObject({ statusCode: 404 })
  })

  it('stops serving the 404 once a site is created for that host', async () => {
    const host = 'later.localhost'
    const first = mkSiteEvent({ host, path: '/' })
    expect(await (multiSiteMiddleware as MiddlewareFn)(first)).toContain('Site not found')

    // What POST /api/v1/admin/sites does: insert the row, then clear the host's cache.
    await seedSite(getCurrentTestDb(), { id: 'site-mw-later', domain: host, status: 'active', setupCompleted: false })
    clearSiteCache(host)

    const second = mkSiteEvent({ host, path: '/setup' })
    expect(await (multiSiteMiddleware as MiddlewareFn)(second)).toBeUndefined()
    expect((second as unknown as { context: Record<string, unknown> }).context.siteId).toBe('site-mw-later')
    await getCurrentTestDb().delete(sites).where(eq(sites.id, 'site-mw-later'))
    clearSiteCache(host)
  })

  describe('GET /api/v1/setup/status on an unknown host', () => {
    beforeAll(async () => {
      await seedUser(getCurrentTestDb(), { email: 'setup-status@middleware.test' })
    })

    it('does not ask for setup when other sites exist', async () => {
      const event = mkSiteEvent({ host: 'www.unknown.localhost', path: '/api/v1/setup/status' })
      const result = await (setupStatusHandler as MiddlewareFn)(event) as { needsSetup: boolean }
      expect(result.needsSetup).toBe(false)
    })

    it('still asks for setup on a known site that has not finished it', async () => {
      await seedSite(getCurrentTestDb(), { id: 'site-mw-pending', domain: 'pending.localhost', status: 'active', setupCompleted: false })
      const event = mkSiteEvent({ host: 'pending.localhost', path: '/api/v1/setup/status' })
      const result = await (setupStatusHandler as MiddlewareFn)(event) as { needsSetup: boolean }
      expect(result.needsSetup).toBe(true)
      await getCurrentTestDb().delete(sites).where(eq(sites.id, 'site-mw-pending'))
    })
  })

  it('bypasses DB lookup for /api/v1/setup paths', async () => {
    const event = mkSiteEvent({ host: 'unknown-host.localhost', path: '/api/v1/setup/complete' })
    // Should return early without throwing, leaving siteId as whatever was in context
    const result = await (multiSiteMiddleware as MiddlewareFn)(event)
    expect(result).toBeUndefined()
  })

  it('bypasses DB lookup for /api/auth paths', async () => {
    const event = mkSiteEvent({ host: 'unknown-host.localhost', path: '/api/auth/session' })
    const result = await (multiSiteMiddleware as MiddlewareFn)(event)
    expect(result).toBeUndefined()
  })

  it('returns maintenance HTML for public paths when site is in maintenance mode', async () => {
    const event = mkSiteEvent({ host: 'site-b.localhost', path: '/my-page' })
    const result = await (multiSiteMiddleware as MiddlewareFn)(event) as string

    expect(typeof result).toBe('string')
    expect(result).toContain('Down for maintenance')
    expect((event as unknown as { _status: number })._status).toBe(503)
  })

  it('does not intercept /admin paths during maintenance mode', async () => {
    const event = mkSiteEvent({ host: 'site-b.localhost', path: '/admin/dashboard' })
    const result = await (multiSiteMiddleware as MiddlewareFn)(event)

    // Admin path should not return the maintenance page (returns undefined to pass through)
    expect(result).toBeUndefined()
    expect((event as unknown as { _status?: number })._status).not.toBe(503)
  })

  it('does not intercept /api paths during maintenance mode', async () => {
    const event = mkSiteEvent({ host: 'site-b.localhost', path: '/api/v1/content' })
    const result = await (multiSiteMiddleware as MiddlewareFn)(event)
    expect(result).toBeUndefined()
  })

  it('keeps the sign-in pages open during maintenance mode (or nobody could switch it off)', async () => {
    for (const path of ['/login', '/forgot-password', '/reset-password']) {
      const event = mkSiteEvent({ host: 'site-b.localhost', path })
      expect(await (multiSiteMiddleware as MiddlewareFn)(event)).toBeUndefined()
    }
  })

  it.each(['/invitation', '/manifest.webmanifest'])('keeps %s open during maintenance mode (QA BUG-003/004)', async (path) => {
    const event = mkSiteEvent({ host: 'site-b.localhost', path })
    const result = await (multiSiteMiddleware as MiddlewareFn)(event)
    expect(result).toBeUndefined()
  })

  it('shows a shared preview link\'s own page during maintenance mode, and nothing else (QA BUG-008)', async () => {
    const db = getCurrentTestDb()
    const typeId = await seedContentType(db, SITE_B, { slug: 'page' })
    const future = new Date(Date.now() + 3_600_000).toISOString()
    await seedContentItem(db, SITE_B, typeId, { slug: 'launch-draft', status: 'draft', previewToken: 'tok-maint-preview', previewTokenExpiresAt: future })
    const onPage = createMockEvent({ headers: { host: 'site-b.localhost' }, path: '/launch-draft', cookies: { __nuxflow_preview: 'tok-maint-preview' } }) as unknown as H3Event
    expect(await (multiSiteMiddleware as MiddlewareFn)(onPage)).toBeUndefined()
    const elsewhere = createMockEvent({ headers: { host: 'site-b.localhost' }, path: '/other-page', cookies: { __nuxflow_preview: 'tok-maint-preview' } }) as unknown as H3Event
    expect(await (multiSiteMiddleware as MiddlewareFn)(elsewhere)).toContain('Down for maintenance')
  })

  it("shows the site's team the real site during maintenance mode", async () => {
    const editor = await seedUser(getCurrentTestDb(), { email: 'maint-editor@middleware.test' })
    await seedRole(getCurrentTestDb(), editor, SITE_B, 'editor')
    const event = mkSiteEvent({ host: 'site-b.localhost', path: '/my-page' }) as unknown as { context: Record<string, unknown> }
    event.context._session = { user: { id: editor } }
    expect(await (multiSiteMiddleware as MiddlewareFn)(event as unknown as H3Event)).toBeUndefined()
  })

  describe('suspended site — blocks everything except a super admin', () => {
    let suspendedSuperAdmin: string

    beforeAll(async () => {
      // Super admin status is granted on SITE_A (cross-site by design — see
      // hasSuperAdminRole/requireSuperAdmin) rather than on the suspended site itself,
      // to exercise the actual real-world case: an operator managing a suspended site
      // from their own super-admin grant elsewhere, not a role row on that site.
      suspendedSuperAdmin = await seedUser(getCurrentTestDb(), { email: 'suspended-super@middleware.test' })
      await seedRole(getCurrentTestDb(), suspendedSuperAdmin, SITE_A, 'super_admin')
    })

    it('keeps /login open on a suspended site so a signed-out super admin can get back in', async () => {
      const event = mkSiteEvent({ host: 'site-c.localhost', path: '/login' })
      expect(await (multiSiteMiddleware as MiddlewareFn)(event)).toBeUndefined()
    })

    it('returns a 403 suspended page for public paths', async () => {
      const event = mkSiteEvent({ host: 'site-c.localhost', path: '/my-page' })
      const result = await (multiSiteMiddleware as MiddlewareFn)(event) as string

      expect(typeof result).toBe('string')
      expect(result).toContain('Site suspended')
      expect((event as unknown as { _status: number })._status).toBe(403)
    })

    it('blocks /admin paths for an unauthenticated visitor', async () => {
      const event = mkSiteEvent({ host: 'site-c.localhost', path: '/admin/dashboard' })
      const result = await (multiSiteMiddleware as MiddlewareFn)(event)
      expect(result).toContain('Site suspended')
      expect((event as unknown as { _status: number })._status).toBe(403)
    })

    it('blocks /admin paths for an authenticated non-super-admin', async () => {
      const nonSuperAdmin = await seedUser(getCurrentTestDb(), { email: 'suspended-nonsuper@middleware.test' })
      await seedRole(getCurrentTestDb(), nonSuperAdmin, SITE_A, 'admin')

      const event = mkSiteEvent({ host: 'site-c.localhost', path: '/admin/dashboard' }) as unknown as
        { context: Record<string, unknown> }
      event.context._session = { user: { id: nonSuperAdmin } }
      const result = await (multiSiteMiddleware as MiddlewareFn)(event as unknown as H3Event)
      expect(result).toContain('Site suspended')
    })

    it('blocks /api paths with a JSON error for an unauthenticated request', async () => {
      const event = mkSiteEvent({ host: 'site-c.localhost', path: '/api/v1/content' })
      const result = await (multiSiteMiddleware as MiddlewareFn)(event) as { statusCode: number }
      expect(result).toMatchObject({ statusCode: 403 })
    })

    it('lets a super admin (with no role row on the suspended site itself) through to /admin', async () => {
      const event = mkSiteEvent({ host: 'site-c.localhost', path: '/admin/dashboard' }) as unknown as
        { context: Record<string, unknown> }
      event.context._session = { user: { id: suspendedSuperAdmin } }
      const result = await (multiSiteMiddleware as MiddlewareFn)(event as unknown as H3Event)
      expect(result).toBeUndefined()
      expect((event as unknown as { _status?: number })._status).not.toBe(403)
    })

    it('lets a super admin through to /api on the suspended site', async () => {
      const event = mkSiteEvent({ host: 'site-c.localhost', path: '/api/v1/content' }) as unknown as
        { context: Record<string, unknown> }
      event.context._session = { user: { id: suspendedSuperAdmin } }
      const result = await (multiSiteMiddleware as MiddlewareFn)(event as unknown as H3Event)
      expect(result).toBeUndefined()
    })
  })

  describe('single-site fallback self-heal (exactly one site in the DB)', () => {
    let adminUserId: string

    // Isolate this block to exactly one site by temporarily removing SITE_B and SITE_C —
    // the self-heal write only fires when the fallback matched exactly one site.
    beforeAll(async () => {
      await getCurrentTestDb().delete(sites).where(eq(sites.id, SITE_B))
      await getCurrentTestDb().delete(sites).where(eq(sites.id, SITE_C))
      adminUserId = await seedUser(getCurrentTestDb(), { email: 'self-heal-admin@middleware.test' })
      await seedRole(getCurrentTestDb(), adminUserId, SITE_A, 'admin')
    })

    afterAll(async () => {
      await seedSite(getCurrentTestDb(), { id: SITE_B, domain: 'site-b.localhost', status: 'maintenance', setupCompleted: true })
      await seedSite(getCurrentTestDb(), { id: SITE_C, domain: 'site-c.localhost', status: 'suspended', setupCompleted: true })
    })

    it('does NOT rewrite the site domain on /admin paths without an authenticated admin session', async () => {
      // `Host` is fully attacker-controlled on a Worker with no custom-domain route
      // configured — without a session check, this exact request (an unauthenticated
      // hit on /admin with a forged Host header) used to silently steal the site's
      // domain out from under its real one.
      const event = mkSiteEvent({ host: 'attacker-domain.localhost', path: '/admin/settings' })
      await (multiSiteMiddleware as MiddlewareFn)(event)
      const ctx = (event as unknown as { context: Record<string, unknown> }).context
      expect(ctx.siteId).toBe(SITE_A)

      const row = await getCurrentTestDb().query.sites.findFirst({ where: eq(sites.id, SITE_A) })
      expect(row?.domain).toBe('site-a.localhost')
    })

    it('rewrites the site domain on an unmatched host for /admin paths when signed in as an admin on this site', async () => {
      const event = mkSiteEvent({ host: 'new-domain.localhost', path: '/admin/settings' }) as unknown as
        { context: Record<string, unknown> }
      event.context._session = { user: { id: adminUserId } }
      await (multiSiteMiddleware as MiddlewareFn)(event as unknown as H3Event)
      const ctx = event.context
      expect(ctx.siteId).toBe(SITE_A)

      const row = await getCurrentTestDb().query.sites.findFirst({ where: eq(sites.id, SITE_A) })
      expect(row?.domain).toBe('new-domain.localhost')

      // Restore for the next test in this block
      await getCurrentTestDb().update(sites).set({ domain: 'site-a.localhost' }).where(eq(sites.id, SITE_A))
    })

    // An admin signed in on the preview address or the www twin used to move the stored
    // domain there — after which every visit to the real domain got X-Robots-Tag: noindex
    // (05.seo-headers.ts) and canonicals/sitemaps pointed at the preview address.
    it.each([
      ['a *.workers.dev preview address', 'nuxflow.acct.workers.dev', 'site-a.localhost'],
      ['the www. twin of the stored domain', 'www.site-a.localhost', 'site-a.localhost'],
      ['the bare twin of a www. domain', 'site-a.localhost', 'www.site-a.localhost'],
    ])('does NOT move the site domain to %s, even for a signed-in admin', async (_label, host, stored) => {
      await getCurrentTestDb().update(sites).set({ domain: stored }).where(eq(sites.id, SITE_A))
      const event = mkSiteEvent({ host, path: '/admin/settings' }) as unknown as { context: Record<string, unknown> }
      event.context._session = { user: { id: adminUserId } }
      await (multiSiteMiddleware as MiddlewareFn)(event as unknown as H3Event)
      expect(event.context.siteId).toBe(SITE_A)

      const row = await getCurrentTestDb().query.sites.findFirst({ where: eq(sites.id, SITE_A) })
      expect(row?.domain).toBe(stored)
      await getCurrentTestDb().update(sites).set({ domain: 'site-a.localhost' }).where(eq(sites.id, SITE_A))
    })

    it('still moves a workers.dev domain to the real one (the migration self-heal is for)', async () => {
      await getCurrentTestDb().update(sites).set({ domain: 'nuxflow.acct.workers.dev' }).where(eq(sites.id, SITE_A))
      const event = mkSiteEvent({ host: 'real-domain.localhost', path: '/admin' }) as unknown as { context: Record<string, unknown> }
      event.context._session = { user: { id: adminUserId } }
      await (multiSiteMiddleware as MiddlewareFn)(event as unknown as H3Event)

      const row = await getCurrentTestDb().query.sites.findFirst({ where: eq(sites.id, SITE_A) })
      expect(row?.domain).toBe('real-domain.localhost')
      await getCurrentTestDb().update(sites).set({ domain: 'site-a.localhost' }).where(eq(sites.id, SITE_A))
    })

    it('does NOT rewrite the site domain on an unmatched host for public paths (e.g. a crawler hitting an unrelated domain)', async () => {
      const event = mkSiteEvent({ host: 'some-crawler-hit.localhost', path: '/robots.txt' })
      await (multiSiteMiddleware as MiddlewareFn)(event)
      const ctx = (event as unknown as { context: Record<string, unknown> }).context

      // Still served via fallback so the request doesn't 404 outright...
      expect(ctx.siteId).toBe(SITE_A)

      // ...but the real domain must be left untouched.
      const row = await getCurrentTestDb().query.sites.findFirst({ where: eq(sites.id, SITE_A) })
      expect(row?.domain).toBe('site-a.localhost')
    })

    it('serves "Site not found" for an unknown host once the install is a hosting platform (QA BUG-049)', async () => {
      const db = getCurrentTestDb()
      await db.update(sites).set({ isPrimary: true }).where(eq(sites.id, SITE_A))
      await seedSetting(db, SITE_A, 'platform.hosting_enabled', true)
      clearHostingPlatformCache()
      try {
        const event = mkSiteEvent({ host: 'old-customer.sites.localhost', path: '/admin' }) as unknown as { context: Record<string, unknown> }
        event.context._session = { user: { id: adminUserId } }
        await (multiSiteMiddleware as MiddlewareFn)(event as unknown as H3Event)
        expect(event.context.siteId ?? null).toBeNull()
        const row = await db.query.sites.findFirst({ where: eq(sites.id, SITE_A) })
        expect(row?.domain).toBe('site-a.localhost')
      }
      finally {
        await db.delete(siteSettings).where(eq(siteSettings.key, 'platform.hosting_enabled'))
        await db.update(sites).set({ isPrimary: false }).where(eq(sites.id, SITE_A))
        clearHostingPlatformCache()
        clearSiteCache()
      }
    })
  })
})
