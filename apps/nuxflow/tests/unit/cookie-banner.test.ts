import { describe, it, expect } from 'vitest'
import {
  CONSENT_NEEDED_ATTR, DEFAULT_COOKIE_BANNER, cookieBannerApplies, cookieBannerPolicyVersion, parseCookieBannerSettings, publicCookieBanner,
} from '../../shared/lib/cookie-banner'

const root = (attrs: string[]) => ({ hasAttribute: (name: string) => attrs.includes(name) })

describe('parseCookieBannerSettings', () => {
  it('fills in the defaults for anything missing or wrong', () => {
    expect(parseCookieBannerSettings(undefined)).toEqual(DEFAULT_COOKIE_BANNER)
    expect(parseCookieBannerSettings({ mode: 'sometimes', codeWaitsForConsent: 'yes', message: 42 })).toEqual(DEFAULT_COOKIE_BANNER)
  })

  it('keeps the owner’s wording, trimmed and capped, with blanks falling back', () => {
    const s = parseCookieBannerSettings({ mode: 'always', message: '  Hola  ', acceptLabel: 'x'.repeat(100), rejectLabel: '   ' })
    expect(s.mode).toBe('always')
    expect(s.message).toBe('Hola')
    expect(s.acceptLabel).toHaveLength(40)
    expect(s.rejectLabel).toBe(DEFAULT_COOKIE_BANNER.rejectLabel)
  })

  it('takes a site path or an https link for the policy, and nothing that leaves the site oddly', () => {
    expect(parseCookieBannerSettings({ policyUrl: '/legal/cookies' }).policyUrl).toBe('/legal/cookies')
    expect(parseCookieBannerSettings({ policyUrl: 'https://example.com/privacy' }).policyUrl).toBe('https://example.com/privacy')
    expect(parseCookieBannerSettings({ policyUrl: '' }).policyUrl).toBe('')
    for (const bad of ['//evil.example', '/\\evil.example', 'javascript:alert(1)', 'http://example.com']) {
      expect(parseCookieBannerSettings({ policyUrl: bad }).policyUrl).toBe(DEFAULT_COOKIE_BANNER.policyUrl)
    }
  })

  it('leaves the server-only code switch out of the public payload', () => {
    expect(publicCookieBanner(DEFAULT_COOKIE_BANNER)).not.toHaveProperty('codeWaitsForConsent')
  })
})

describe('cookieBannerApplies', () => {
  it('is never shown when off, always when always', () => {
    expect(cookieBannerApplies({ mode: 'off' }, root([CONSENT_NEEDED_ATTR]))).toBe(false)
    expect(cookieBannerApplies({ mode: 'always' }, root([]))).toBe(true)
  })

  it('in automatic mode, follows the page’s marker that code is waiting for consent', () => {
    expect(cookieBannerApplies({ mode: 'auto' }, root([CONSENT_NEEDED_ATTR]))).toBe(true)
    expect(cookieBannerApplies({ mode: 'auto' }, root([]))).toBe(false)
    expect(cookieBannerApplies(null, root([CONSENT_NEEDED_ATTR]))).toBe(true)
  })
})

describe('cookieBannerPolicyVersion', () => {
  it('produces a deterministic version tag that changes when wording or policyUrl changes', () => {
    const v1 = cookieBannerPolicyVersion(DEFAULT_COOKIE_BANNER)
    const v2 = cookieBannerPolicyVersion({ ...DEFAULT_COOKIE_BANNER })
    const v3 = cookieBannerPolicyVersion({ ...DEFAULT_COOKIE_BANNER, message: 'Updated wording' })
    expect(v1).toMatch(/^v1:[0-9a-f]{8}$/)
    expect(v1).toBe(v2)
    expect(v3).not.toBe(v1)
  })
})
