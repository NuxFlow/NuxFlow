import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { H3Event } from 'h3'

const siteKey = vi.hoisted(() => ({ value: '' }))
vi.mock('../../server/utils/settings', () => ({ resolveStringSetting: vi.fn(async () => siteKey.value) }))
vi.mock('../../server/utils/client-ip', () => ({ getClientIp: () => '1.2.3.4' }))

const { verifyTurnstile, passesSiteTurnstile } = await import('../../server/utils/turnstile')

describe('verifyTurnstile', () => {
  beforeEach(() => {
    delete process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('returns true when the secret key is not configured (Turnstile is opt-in)', async () => {
    const result = await verifyTurnstile('any-token')
    expect(result).toBe(true)
  })

  it('returns true when Cloudflare returns success: true', async () => {
    process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY = 'test-secret'
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    })
    vi.stubGlobal('fetch', mockFetch)

    const result = await verifyTurnstile('valid-token', '1.2.3.4')
    expect(result).toBe(true)
    expect(mockFetch).toHaveBeenCalledOnce()
  })

  it('returns false when Cloudflare returns success: false', async () => {
    process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY = 'test-secret'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: false, 'error-codes': ['invalid-input-response'] }),
    }))

    const result = await verifyTurnstile('bad-token')
    expect(result).toBe(false)
  })

  it('sends the token and secret as FormData', async () => {
    process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY = 'my-key'
    let capturedBody: FormData | null = null
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url, opts) => {
      capturedBody = opts.body as FormData
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) })
    }))

    await verifyTurnstile('tok-abc')
    expect(capturedBody).toBeInstanceOf(FormData)
    expect(capturedBody!.get('secret')).toBe('my-key')
    expect(capturedBody!.get('response')).toBe('tok-abc')
  })

  it('includes remoteip in FormData when IP is provided', async () => {
    process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY = 'key'
    let capturedBody: FormData | null = null
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url, opts) => {
      capturedBody = opts.body as FormData
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) })
    }))

    await verifyTurnstile('tok', '10.0.0.1')
    expect(capturedBody!.get('remoteip')).toBe('10.0.0.1')
  })

  it('fails the check when siteverify answers with an error status', async () => {
    process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY = 'key'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 502, json: async () => { throw new Error('not JSON') } }))

    expect(await verifyTurnstile('tok')).toBe(false)
  })

  it('fails the check when siteverify cannot be reached', async () => {
    process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY = 'key'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')))

    expect(await verifyTurnstile('tok')).toBe(false)
  })
})

describe('passesSiteTurnstile (QA BUG-050)', () => {
  const event = {} as H3Event
  beforeEach(() => {
    process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY = 'test-secret'
    siteKey.value = ''
  })
  afterEach(() => {
    delete process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY
    vi.unstubAllGlobals()
  })

  it('lets a form through when this site has no site key (no widget can render)', async () => {
    const mockFetch = vi.fn()
    vi.stubGlobal('fetch', mockFetch)
    expect(await passesSiteTurnstile(event, undefined)).toBe(true)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('checks the token when the site has a key', async () => {
    siteKey.value = '0x4AAA-site-key'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: false }) }))
    expect(await passesSiteTurnstile(event, 'bad')).toBe(false)
  })
})
