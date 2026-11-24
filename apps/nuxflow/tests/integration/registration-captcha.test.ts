import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { H3Event } from 'h3'
import { createMockEvent } from '../helpers/event'

const state = vi.hoisted(() => ({ secret: 'secret' as string | null, enabled: true, siteKey: 'site-key', verified: true }))

vi.mock('../../server/utils/turnstile', () => ({
  getTurnstileSecret: () => state.secret,
  verifyTurnstile: vi.fn(async () => state.verified),
}))
vi.mock('../../server/utils/site-info', () => ({
  getPrimarySite: async () => ({ id: 'primary' }),
  eventForSite: (e: H3Event) => e,
}))
vi.mock('../../server/utils/settings', () => ({
  resolveBooleanSetting: async () => state.enabled,
  resolveStringSetting: async () => state.siteKey,
}))

const { assertRegistrationCaptcha } = await import('../../server/utils/sign-in-captcha')

function ev(token?: string): H3Event {
  return createMockEvent({ headers: token ? { 'x-captcha-response': token } : {} }) as unknown as H3Event
}

describe('assertRegistrationCaptcha', () => {
  beforeEach(() => Object.assign(state, { secret: 'secret', enabled: true, siteKey: 'site-key', verified: true }))

  it('does nothing unless the sign-in check is fully set up (secret, site key and switch)', async () => {
    for (const off of [{ secret: null }, { enabled: false }, { siteKey: '' }]) {
      Object.assign(state, { secret: 'secret', enabled: true, siteKey: 'site-key' }, off)
      await expect(assertRegistrationCaptcha(ev())).resolves.toBeUndefined()
    }
  })

  it('refuses a missing or failed token when it is on, and lets a good one through', async () => {
    await expect(assertRegistrationCaptcha(ev())).rejects.toMatchObject({ statusCode: 403 })
    state.verified = false
    await expect(assertRegistrationCaptcha(ev('bad'))).rejects.toMatchObject({ statusCode: 403 })
    state.verified = true
    await expect(assertRegistrationCaptcha(ev('good'))).resolves.toBeUndefined()
  })
})
