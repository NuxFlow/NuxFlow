/**
 * Unit tests for @nuxflow/canvas's shared consent utility
 * (packages/canvas/src/utils/consent.ts).
 */
import { afterEach, describe, it, expect, vi } from 'vitest'
import { CONSENT_MAX_AGE_SECONDS, GDPR_COUNTRIES, STATS_OPT_OUT_KEY, hasConsentFor, hasOptedOutOfStats, hasOptionalConsent, isGdprCountry, parseConsentFromHeader, setStatsOptOut, writeConsentCookie } from '../../../../packages/canvas/src/utils/consent'

describe('parseConsentFromHeader', () => {
  it('returns null when the header is missing entirely', () => {
    expect(parseConsentFromHeader(undefined)).toBeNull()
    expect(parseConsentFromHeader(null)).toBeNull()
    expect(parseConsentFromHeader('')).toBeNull()
  })

  it('returns null when the cookie is absent from a header with other cookies', () => {
    expect(parseConsentFromHeader('other=1; another=2')).toBeNull()
  })

  it('parses a granted-all consent cookie among other cookies', () => {
    const state = { necessary: true, analytics: true, marketing: true, ts: '2026-01-01T00:00:00.000Z' }
    const header = `foo=bar; nuxflow_consent=${encodeURIComponent(JSON.stringify(state))}; baz=qux`
    expect(parseConsentFromHeader(header)).toEqual(state)
  })

  it('parses a necessary-only (declined) consent cookie', () => {
    const state = { necessary: true, analytics: false, marketing: false, ts: '2026-01-01T00:00:00.000Z' }
    const header = `nuxflow_consent=${encodeURIComponent(JSON.stringify(state))}`
    expect(parseConsentFromHeader(header)).toEqual(state)
  })

  it('returns null for malformed JSON rather than throwing', () => {
    expect(parseConsentFromHeader('nuxflow_consent=not-json')).toBeNull()
  })

  it('returns null when analytics/marketing are missing or not booleans', () => {
    expect(parseConsentFromHeader(`nuxflow_consent=${encodeURIComponent(JSON.stringify({ necessary: true }))}`)).toBeNull()
    expect(parseConsentFromHeader(`nuxflow_consent=${encodeURIComponent(JSON.stringify({ analytics: 'yes', marketing: 'no' }))}`)).toBeNull()
  })

  it('defaults a missing/non-string ts to an empty string rather than failing', () => {
    const header = `nuxflow_consent=${encodeURIComponent(JSON.stringify({ analytics: true, marketing: false }))}`
    expect(parseConsentFromHeader(header)?.ts).toBe('')
  })

  it('preserves consentId and policyVersion when present', () => {
    const state = { necessary: true, analytics: true, marketing: false, ts: '2026-01-01T00:00:00.000Z', consentId: 'abc-123', policyVersion: 'v1:deadbeef' }
    const header = `nuxflow_consent=${encodeURIComponent(JSON.stringify(state))}`
    expect(parseConsentFromHeader(header)).toEqual(state)
  })
})

describe('hasOptionalConsent', () => {
  it('is false for null (no decision recorded yet)', () => {
    expect(hasOptionalConsent(null)).toBe(false)
  })

  it('is false when both analytics and marketing are declined', () => {
    expect(hasOptionalConsent({ necessary: true, analytics: false, marketing: false, ts: '' })).toBe(false)
  })

  it('is true when either analytics or marketing is granted', () => {
    expect(hasOptionalConsent({ necessary: true, analytics: true, marketing: false, ts: '' })).toBe(true)
    expect(hasOptionalConsent({ necessary: true, analytics: false, marketing: true, ts: '' })).toBe(true)
  })
})

describe('hasConsentFor', () => {
  it('enforces strict category separation', () => {
    const analyticsOnly = { necessary: true as const, analytics: true, marketing: false, ts: '' }
    const marketingOnly = { necessary: true as const, analytics: false, marketing: true, ts: '' }
    const both = { necessary: true as const, analytics: true, marketing: true, ts: '' }
    expect(hasConsentFor(null, 'analytics')).toBe(false)
    expect(hasConsentFor(analyticsOnly, 'analytics')).toBe(true)
    expect(hasConsentFor(analyticsOnly, 'marketing')).toBe(false)
    expect(hasConsentFor(analyticsOnly, 'both')).toBe(false)
    expect(hasConsentFor(marketingOnly, 'marketing')).toBe(true)
    expect(hasConsentFor(marketingOnly, 'analytics')).toBe(false)
    expect(hasConsentFor(both, 'both')).toBe(true)
  })
})

describe('isGdprCountry', () => {
  it('is false for a missing or empty country code', () => {
    expect(isGdprCountry(undefined)).toBe(false)
    expect(isGdprCountry(null)).toBe(false)
    expect(isGdprCountry('')).toBe(false)
  })

  it('is true for every code in the shared GDPR_COUNTRIES list', () => {
    for (const code of GDPR_COUNTRIES) {
      expect(isGdprCountry(code)).toBe(true)
    }
  })

  it('is case-insensitive', () => {
    expect(isGdprCountry('de')).toBe(true)
    expect(isGdprCountry('De')).toBe(true)
  })

  it('is false for a country outside the zone', () => {
    expect(isGdprCountry('US')).toBe(false)
    expect(isGdprCountry('JP')).toBe(false)
  })
})

describe('objecting to visitor statistics', () => {
  afterEach(() => {
    setStatsOptOut(false)
    vi.unstubAllGlobals()
  })

  it('counts visitors until they object, and again if they change their mind', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) },
    })
    expect(hasOptedOutOfStats()).toBe(false)
    setStatsOptOut(true)
    expect(hasOptedOutOfStats()).toBe(true)
    expect(store.get(STATS_OPT_OUT_KEY)).toBe('1')
    setStatsOptOut(false)
    expect(hasOptedOutOfStats()).toBe(false)
    expect(store.size).toBe(0)
  })

  it('still honours the choice when the browser refuses storage', () => {
    const refuse = () => { throw new Error('denied') }
    vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse, removeItem: refuse })
    expect(hasOptedOutOfStats()).toBe(false)
    setStatsOptOut(true)
    expect(hasOptedOutOfStats()).toBe(true)
  })
})

describe('writeConsentCookie', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('remembers a choice for about six months', () => {
    const doc = { cookie: '' }
    vi.stubGlobal('document', doc)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null)))
    writeConsentCookie(true, false)
    expect(doc.cookie).toContain(`max-age=${CONSENT_MAX_AGE_SECONDS};`)
    expect(CONSENT_MAX_AGE_SECONDS / 86_400).toBe(182)
  })
})
