import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { H3Event } from 'h3'

const state = vi.hoisted(() => ({
  settings: {} as Record<string, string>,
  envSecret: '',
  withheld: false,
}))
vi.mock('../../server/utils/settings', () => ({
  resolveStringSetting: vi.fn(async (_e: unknown, key: string) => state.settings[key] ?? ''),
  isEnvFallbackWithheld: vi.fn(async () => state.withheld),
}))
vi.mock('nitropack/runtime', () => ({ useRuntimeConfig: () => ({ turnstileSecretKey: state.envSecret }) }))
vi.mock('../../server/utils/db', () => ({ useDb: () => ({}) }))
vi.mock('../../server/utils/site-info', () => ({ isPrimarySite: vi.fn(async () => false), getSiteInfo: vi.fn(async () => null) }))
vi.mock('../../server/utils/hosting-platform', () => ({ isHostingPlatform: vi.fn(async () => false) }))
vi.mock('../../server/utils/hosting-billing', () => ({ hostingSitesDomain: () => '' }))
vi.mock('../../server/utils/control-plane', () => ({ getPlatformSetting: vi.fn(async () => null) }))
vi.mock('../../server/utils/page-cache', () => ({ PAGE_CACHE_TTL_SECONDS: 3600 }))
vi.mock('../../server/utils/client-ip', () => ({ getClientIp: () => '1.2.3.4' }))

const { verifyTurnstile, passesSiteTurnstile, getTurnstileSecret, onSitesDomain } = await import('../../server/utils/turnstile')

describe('onSitesDomain', () => {
  it('covers the sites domain and its subdomains only', () => {
    expect(onSitesDomain('nuxflow.site', 'nuxflow.site')).toBe(true)
    expect(onSitesDomain('Bakery.nuxflow.site', 'nuxflow.site')).toBe(true)
    expect(onSitesDomain('bakery.co.uk', 'nuxflow.site')).toBe(false)
    expect(onSitesDomain('evilnuxflow.site', 'nuxflow.site')).toBe(false)
    expect(onSitesDomain('bakery.nuxflow.site', '')).toBe(false)
  })
})

describe('verifyTurnstile', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('returns true when the secret key is not configured (Turnstile is opt-in)', async () => {
    const result = await verifyTurnstile(null, 'any-token')
    expect(result).toBe(true)
  })

  it('returns true when Cloudflare returns success: true', async () => {
    const secret = 'test-secret'
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    })
    vi.stubGlobal('fetch', mockFetch)

    const result = await verifyTurnstile(secret, 'valid-token', '1.2.3.4')
    expect(result).toBe(true)
    expect(mockFetch).toHaveBeenCalledOnce()
  })

  it('returns false when Cloudflare returns success: false', async () => {
    const secret = 'test-secret'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: false, 'error-codes': ['invalid-input-response'] }),
    }))

    const result = await verifyTurnstile(secret, 'bad-token')
    expect(result).toBe(false)
  })

  it('sends the token and secret as FormData', async () => {
    const secret = 'my-key'
    let capturedBody: FormData | null = null
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url, opts) => {
      capturedBody = opts.body as FormData
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) })
    }))

    await verifyTurnstile(secret, 'tok-abc')
    expect(capturedBody).toBeInstanceOf(FormData)
    expect(capturedBody!.get('secret')).toBe('my-key')
    expect(capturedBody!.get('response')).toBe('tok-abc')
  })

  it('includes remoteip in FormData when IP is provided', async () => {
    const secret = 'key'
    let capturedBody: FormData | null = null
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url, opts) => {
      capturedBody = opts.body as FormData
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) })
    }))

    await verifyTurnstile(secret, 'tok', '10.0.0.1')
    expect(capturedBody!.get('remoteip')).toBe('10.0.0.1')
  })

  it('fails the check when siteverify answers with an error status', async () => {
    const secret = 'key'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 502, json: async () => { throw new Error('not JSON') } }))

    expect(await verifyTurnstile(secret, 'tok')).toBe(false)
  })

  it('fails the check when siteverify cannot be reached', async () => {
    const secret = 'key'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')))

    expect(await verifyTurnstile(secret, 'tok')).toBe(false)
  })
})

describe('getTurnstileSecret', () => {
  const event = { context: { siteId: 's1' } } as unknown as H3Event
  beforeEach(() => {
    state.settings = {}
    state.envSecret = ''
    state.withheld = false
    delete process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY
  })
  afterEach(() => {
    delete process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY
  })

  it('is null when neither the site nor the env has one', async () => {
    expect(await getTurnstileSecret(event)).toBeNull()
  })

  it('prefers the secret saved in Settings → Integrations', async () => {
    state.settings['integrations.turnstile_secret_key'] = 'site-secret'
    state.envSecret = 'env-secret'
    expect(await getTurnstileSecret(event)).toBe('site-secret')
  })

  it('falls back to NUXT_TURNSTILE_SECRET_KEY, then the older CLOUDFLARE_TURNSTILE_SECRET_KEY', async () => {
    process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY = 'legacy-secret'
    expect(await getTurnstileSecret(event)).toBe('legacy-secret')
    state.envSecret = 'env-secret'
    expect(await getTurnstileSecret(event)).toBe('env-secret')
  })

  it('withholds the env backup where the site may not inherit it (hosted customer sites)', async () => {
    state.envSecret = 'env-secret'
    state.withheld = true
    expect(await getTurnstileSecret(event)).toBeNull()
    state.settings['integrations.turnstile_secret_key'] = 'own-secret'
    expect(await getTurnstileSecret(event)).toBe('own-secret')
  })
})

describe('passesSiteTurnstile (QA BUG-050)', () => {
  const event = { context: { siteId: 's1' } } as unknown as H3Event
  beforeEach(() => {
    state.settings = { 'integrations.turnstile_secret_key': 'test-secret' }
    state.envSecret = ''
    state.withheld = false
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lets a form through when this site has no site key (no widget can render)', async () => {
    const mockFetch = vi.fn()
    vi.stubGlobal('fetch', mockFetch)
    expect(await passesSiteTurnstile(event, undefined)).toBe(true)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('lets a form through when the site key has no secret to check it with', async () => {
    state.settings = { 'integrations.turnstile_site_key': '0x4AAA-site-key' }
    const mockFetch = vi.fn()
    vi.stubGlobal('fetch', mockFetch)
    expect(await passesSiteTurnstile(event, 'tok')).toBe(true)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('checks the token with this site\'s own secret', async () => {
    state.settings['integrations.turnstile_site_key'] = '0x4AAA-site-key'
    let sent: FormData | null = null
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url, opts) => {
      sent = opts.body as FormData
      return Promise.resolve({ ok: true, json: async () => ({ success: false }) })
    }))
    expect(await passesSiteTurnstile(event, 'bad')).toBe(false)
    expect(sent!.get('secret')).toBe('test-secret')
  })
})
