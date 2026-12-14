/**
 * Turnstile the hosting platform provides for customer sites (server/utils/turnstile.ts):
 * the operator's pair covers customer sites on the sites domain, never a site on its own
 * domain or the primary site, gives way to a site's own keys, and is only enforced once
 * cached pages have had time to show the widget.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { siteSettings } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedSetting } from '../helpers/seed'
import { encryptText } from '../../server/utils/encryption'
import { clearSiteInfoCache } from '../../server/utils/site-info'
import { clearHostingPlatformCache } from '../../server/utils/hosting-platform'
import { clearSettingsCache } from '../../server/utils/settings'
import {
  clearPlatformTurnstileCache,
  getSiteTurnstile,
  hostTurnstileStatus,
  passesSiteTurnstile,
  PLATFORM_TURNSTILE_GRACE_MS,
} from '../../server/utils/turnstile'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const AUTH_SECRET = 'test-secret-exactly-32-chars-ok!'
const realRuntimeConfig = globalThis.useRuntimeConfig
globalThis.useRuntimeConfig = (() => ({ ...realRuntimeConfig(), hostingSitesDomain: 'sites.test' })) as typeof globalThis.useRuntimeConfig

const PRIMARY = 'ts-primary'
const SUBDOMAIN = 'ts-subdomain'
const OWN_DOMAIN = 'ts-own-domain'
const OWN_KEYS = 'ts-own-keys'

const ev = (siteId: string) => createMockEvent({ siteId }) as unknown as H3Event

async function setPlatformPair(updatedAt: Date): Promise<void> {
  const db = getCurrentTestDb()
  await db.delete(siteSettings).where(and(eq(siteSettings.siteId, PRIMARY), eq(siteSettings.key, 'platform.turnstile_updated_at')))
  await seedSetting(db, PRIMARY, 'platform.turnstile_updated_at', updatedAt.toISOString())
  clearPlatformTurnstileCache()
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: PRIMARY, domain: 'cp.test', isPrimary: true })
  await seedSite(db, { id: SUBDOMAIN, domain: 'bakery.sites.test' })
  await seedSite(db, { id: OWN_DOMAIN, domain: 'bakery.co.uk' })
  await seedSite(db, { id: OWN_KEYS, domain: 'florist.sites.test' })
  await seedSetting(db, PRIMARY, 'platform.hosting_enabled', true)
  await seedSetting(db, PRIMARY, 'platform.turnstile_site_key', '0x4AAA-platform')
  await seedSetting(db, PRIMARY, 'platform.turnstile_secret_key', await encryptText('platform-secret', AUTH_SECRET))
  await seedSetting(db, OWN_KEYS, 'integrations.turnstile_site_key', '0x4AAA-own')
  await seedSetting(db, OWN_KEYS, 'integrations.turnstile_secret_key', await encryptText('own-secret', AUTH_SECRET))
  await setPlatformPair(new Date(Date.now() - PLATFORM_TURNSTILE_GRACE_MS - 1000))
})

afterAll(async () => {
  globalThis.useRuntimeConfig = realRuntimeConfig
  await teardownTestDb()
})

afterEach(() => {
  vi.unstubAllGlobals()
  clearSiteInfoCache()
  clearHostingPlatformCache()
  clearPlatformTurnstileCache()
  clearSettingsCache()
})

describe('platform Turnstile for customer sites', () => {
  it('covers a customer site on the sites domain', async () => {
    expect(await getSiteTurnstile(ev(SUBDOMAIN))).toEqual({ siteKey: '0x4AAA-platform', secret: 'platform-secret', fromPlatform: true, enforced: true })
    expect(await hostTurnstileStatus(ev(SUBDOMAIN))).toBe('active')
  })

  it('stays off a customer\'s own domain, where the widget would not load', async () => {
    expect(await getSiteTurnstile(ev(OWN_DOMAIN))).toBeNull()
    expect(await hostTurnstileStatus(ev(OWN_DOMAIN))).toBe('own-domain')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    expect(await passesSiteTurnstile(ev(OWN_DOMAIN), undefined)).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('never applies to the primary site', async () => {
    expect(await getSiteTurnstile(ev(PRIMARY))).toBeNull()
    expect(await hostTurnstileStatus(ev(PRIMARY))).toBeNull()
  })

  it('gives way to a site\'s own keys', async () => {
    expect(await getSiteTurnstile(ev(OWN_KEYS))).toEqual({ siteKey: '0x4AAA-own', secret: 'own-secret', fromPlatform: false, enforced: true })
  })

  it('checks forms with the platform secret', async () => {
    let sent: FormData | null = null
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url, opts) => {
      sent = opts.body as FormData
      return Promise.resolve({ ok: true, json: async () => ({ success: false }) })
    }))
    expect(await passesSiteTurnstile(ev(SUBDOMAIN), 'bad-token')).toBe(false)
    expect(sent!.get('secret')).toBe('platform-secret')
  })

  it('shows the widget but lets forms through while cached pages catch up', async () => {
    await setPlatformPair(new Date())
    try {
      expect((await getSiteTurnstile(ev(SUBDOMAIN)))?.enforced).toBe(false)
      const fetchMock = vi.fn()
      vi.stubGlobal('fetch', fetchMock)
      expect(await passesSiteTurnstile(ev(SUBDOMAIN), undefined)).toBe(true)
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      await setPlatformPair(new Date(Date.now() - PLATFORM_TURNSTILE_GRACE_MS - 1000))
    }
  })

  it('does nothing while the hosting platform is off', async () => {
    const db = getCurrentTestDb()
    await db.delete(siteSettings).where(and(eq(siteSettings.siteId, PRIMARY), eq(siteSettings.key, 'platform.hosting_enabled')))
    clearHostingPlatformCache()
    try {
      expect(await getSiteTurnstile(ev(SUBDOMAIN))).toBeNull()
    } finally {
      await seedSetting(db, PRIMARY, 'platform.hosting_enabled', true)
    }
  })
})
