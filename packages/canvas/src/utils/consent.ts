// Shared cookie-consent contract for this codebase's two consent UIs — the global
// banner (apps/nuxflow/app/components/public/CookieConsent.vue) and this package's
// CanvasBlockGdpr block — plus the server-side script-injection gate in
// apps/nuxflow/server/plugins/site-settings-resolver.ts. Before this existed, each of
// those three places had its own cookie/localStorage key and its own parsing, so
// "accept" in one was invisible to the other two. One format/key/event, defined once,
// means all three agree about what the visitor actually chose.
//
// No Nuxt dependency (matches sanitize-html.ts in this same directory) — this file is
// plain functions operating on a raw `Cookie` header string, so it works identically
// whether called from `document.cookie` on the client or a request's `cookie` header
// on the server.

export const CONSENT_COOKIE_NAME = 'nuxflow_consent'

// How long a choice is remembered before the banner asks again: six months, the ICO's
// recommendation (UK PECR guidance on storage and access technologies, April 2026).
export const CONSENT_MAX_AGE_SECONDS = 60 * 60 * 24 * 182

// Fired on `window` whenever a consent choice is saved, so a script-activation runtime
// (or another consent UI on the same page) can react immediately instead of requiring
// a page reload to notice the cookie changed.
export const CONSENT_EVENT = 'nuxflow:consent-updated'

export interface ConsentState {
  necessary: true
  analytics: boolean
  marketing: boolean
  ts: string
  consentId?: string
  policyVersion?: string
}

export type ConsentCategory = 'analytics' | 'marketing' | 'any' | 'both'

// EEA member states plus the UK, Switzerland, Norway, Iceland, and Liechtenstein — the
// same zone GDPR/the ePrivacy directive's prior-consent requirement actually applies
// to. Exported so both CanvasBlockGdpr's client-side geo targeting and the server-side
// script gate read the exact same list instead of two copies that can drift apart.
export const GDPR_COUNTRIES = [
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT',
  'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
  'GB', 'IS', 'LI', 'NO', 'CH',
]

export function isGdprCountry(countryCode: string | null | undefined): boolean {
  if (!countryCode) return false
  return GDPR_COUNTRIES.includes(countryCode.toUpperCase())
}

// Parses the consent cookie out of a raw `Cookie` header string. Never throws — a
// missing, malformed, or foreign cookie value is indistinguishable from "no decision
// yet" to every caller, which is the correct fail-safe default (no consent recorded
// means non-essential scripts stay off, not that they default to on).
export function parseConsentFromHeader(cookieHeader: string | null | undefined): ConsentState | null {
  if (!cookieHeader) return null
  const match = cookieHeader.match(/(?:^|;\s*)nuxflow_consent=([^;]*)/)
  if (!match) return null
  try {
    const parsed = JSON.parse(decodeURIComponent(match[1] ?? ''))
    if (parsed && typeof parsed === 'object' && typeof parsed.analytics === 'boolean' && typeof parsed.marketing === 'boolean') {
      return {
        necessary: true,
        analytics: parsed.analytics,
        marketing: parsed.marketing,
        ts: typeof parsed.ts === 'string' ? parsed.ts : '',
        ...(typeof parsed.consentId === 'string' && parsed.consentId ? { consentId: parsed.consentId.slice(0, 64) } : {}),
        ...(typeof parsed.policyVersion === 'string' && parsed.policyVersion ? { policyVersion: parsed.policyVersion.slice(0, 64) } : {}),
      }
    }
  }
  catch {
    // Malformed or foreign cookie value — fall through to "no decision yet" below.
  }
  return null
}

export function readConsentCookie(): ConsentState | null {
  if (typeof document === 'undefined') return null
  return parseConsentFromHeader(document.cookie)
}

/** True when the visitor's browser sends a Global Privacy Control (GPC) opt-out signal. */
export function isGpcEnabled(): boolean {
  if (typeof navigator === 'undefined') return false
  return Boolean((navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl)
}

function generateConsentId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

// Writes the shared cookie, notifies same-page listeners (the other consent UI, and the
// script-activation runtime injected by site-settings-resolver.ts) via CONSENT_EVENT, and
// best-effort logs the choice server-side via POST /api/public/consent (see
// packages/db/src/schema/system.ts's consentLogs table) — a durable record that consent
// was actually captured, independent of the visitor's own cookie, for demonstrating
// compliance (GDPR Article 7(1)) if ever asked. Never awaited and never throws into the
// caller: a visitor's consent choice must take effect in the browser immediately regardless
// of whether this logging call succeeds, reaches a rate limit, or the network is offline.
export function writeConsentCookie(
  analytics: boolean,
  marketing: boolean,
  opts: { consentId?: string; policyVersion?: string } = {},
): ConsentState {
  const consentId = opts.consentId?.trim().slice(0, 64) || generateConsentId()
  const policyVersion = opts.policyVersion?.trim().slice(0, 64) || undefined
  const state: ConsentState = {
    necessary: true,
    analytics,
    marketing,
    ts: new Date().toISOString(),
    consentId,
    ...(policyVersion ? { policyVersion } : {}),
  }
  if (typeof document !== 'undefined') {
    const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : ''
    document.cookie = `${CONSENT_COOKIE_NAME}=${encodeURIComponent(JSON.stringify(state))}; path=/; max-age=${CONSENT_MAX_AGE_SECONDS}; SameSite=Lax${secure}`
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CONSENT_EVENT, { detail: state }))
  }
  if (typeof fetch !== 'undefined') {
    fetch('/api/public/consent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        analytics,
        marketing,
        consentId,
        ...(policyVersion ? { policyVersion } : {}),
      }),
      keepalive: true,
    }).catch(() => {})
  }
  return state
}

export function hasOptionalConsent(consent: ConsentState | null): boolean {
  return !!consent && (consent.analytics || consent.marketing)
}

/** Checks whether a stored consent state satisfies a specific category requirement. */
export function hasConsentFor(consent: ConsentState | null, category: ConsentCategory): boolean {
  if (!consent) return false
  switch (category) {
    case 'analytics': return consent.analytics
    case 'marketing': return consent.marketing
    case 'both': return consent.analytics && consent.marketing
    case 'any': return hasOptionalConsent(consent)
  }
}

/**
 * The `useState` key a page's own GDPR block sets so the app's global cookie banner
 * (apps/nuxflow/app/components/public/CookieConsent.vue) doesn't show a second one.
 * One constant for both sides of the package boundary.
 */
export const GDPR_BLOCK_STATE_KEY = 'nuxflow:gdpr-banner-present'

// ── Objecting to the site's own visitor statistics ───────────────────────────
// NuxFlow's page-view counter sets no cookies, but its script does read from the browser
// (the address, the referrer). UK PECR allows that without consent only when visitors are
// told and have "a simple means of objecting" (Schedule A1, paragraph 5). So counting is on
// by default and both consent UIs carry a switch. Kept in localStorage, not a cookie: a
// cookie the page cache doesn't know turns caching off for that visitor.

export const STATS_OPT_OUT_KEY = 'nuxflow_no_stats'

/** The `useState` key the app sets while this site counts views, so the GDPR block shows the switch. */
export const STATS_COUNTED_STATE_KEY = 'nuxflow:stats-counted'

// Holds the choice for this visit when the browser refuses storage.
let optedOutThisVisit = false

/** Whether this visitor asked not to be counted. */
export function hasOptedOutOfStats(): boolean {
  if (optedOutThisVisit) return true
  try {
    return localStorage.getItem(STATS_OPT_OUT_KEY) === '1'
  }
  catch {
    return false
  }
}

export function setStatsOptOut(optOut: boolean): void {
  optedOutThisVisit = optOut
  try {
    if (optOut) localStorage.setItem(STATS_OPT_OUT_KEY, '1')
    else localStorage.removeItem(STATS_OPT_OUT_KEY)
  }
  catch {
    // Storage blocked: the choice still holds until the page is reloaded.
  }
}
