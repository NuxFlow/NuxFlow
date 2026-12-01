// Settings → Cookies: the cookie banner and whether the site's custom code waits for consent.
// One JSON setting, read leniently (a backup or an old value never breaks a page) and stored
// in its normalised form by the settings PATCH. Import-free: used by the server (the settings
// PATCH, GET /api/public/site, the custom-code gate) and the browser (the banner, the tab).

export const COOKIE_BANNER_KEY = 'privacy.cookie_banner'

/**
 * 'auto'   — shown to visitors in the EU/UK/EEA/Switzerland while the site's custom code is
 *            waiting for their consent (NuxFlow itself sets no tracking cookies: its visitor
 *            stats are cookie-free), so a site without such code shows no banner.
 * 'always' — shown to every visitor until they choose.
 * 'off'    — never shown. Custom code set to wait for consent then never runs for visitors
 *            in those countries, so a site using its own consent tool turns the wait off.
 */
export type CookieBannerMode = 'auto' | 'always' | 'off'

export interface CookieBannerSettings {
  mode: CookieBannerMode
  /** Hold the custom head/body code back until a visitor in those countries accepts. */
  codeWaitsForConsent: boolean
  /** Automatically honour Global Privacy Control (GPC) browser signals as opting out of optional cookies. */
  respectGpc: boolean
  message: string
  acceptLabel: string
  rejectLabel: string
  chooseLabel: string
  /** A page on this site (`/privacy`) or an https link; '' = no link. */
  policyUrl: string
  policyLabel: string
}

export const DEFAULT_COOKIE_BANNER: CookieBannerSettings = {
  mode: 'auto',
  codeWaitsForConsent: true,
  respectGpc: true,
  message: 'We’d like to use optional cookies for analytics and marketing. They stay off unless you allow them, and you can change your mind at any time.',
  acceptLabel: 'Accept all',
  rejectLabel: 'Reject optional',
  chooseLabel: 'Choose',
  policyUrl: '/privacy',
  policyLabel: 'Privacy policy',
}

export const COOKIE_BANNER_LIMITS = { message: 600, label: 40, url: 2048 }

/** The href anything can link to (a menu item, the footer) to reopen the banner. */
export const COOKIE_SETTINGS_HASH = '#cookie-settings'

/** Set on <html> by the server when this page holds custom code back until consent. */
export const CONSENT_NEEDED_ATTR = 'data-nuxflow-consent-needed'

function text(value: unknown, fallback: string, max: number): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim().slice(0, max)
  return trimmed || fallback
}

function policyUrl(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_COOKIE_BANNER.policyUrl
  const v = value.trim().slice(0, COOKIE_BANNER_LIMITS.url)
  if (!v) return ''
  // A path on this site (never //host, which browsers read as another site) or an https link.
  if (v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\')) return v
  return /^https:\/\/[^\s/]+/i.test(v) ? v : DEFAULT_COOKIE_BANNER.policyUrl
}

export function parseCookieBannerSettings(value: unknown): CookieBannerSettings {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  const mode = v.mode === 'always' || v.mode === 'off' || v.mode === 'auto' ? v.mode : DEFAULT_COOKIE_BANNER.mode
  return {
    mode,
    codeWaitsForConsent: typeof v.codeWaitsForConsent === 'boolean' ? v.codeWaitsForConsent : DEFAULT_COOKIE_BANNER.codeWaitsForConsent,
    respectGpc: typeof v.respectGpc === 'boolean' ? v.respectGpc : DEFAULT_COOKIE_BANNER.respectGpc,
    message: text(v.message, DEFAULT_COOKIE_BANNER.message, COOKIE_BANNER_LIMITS.message),
    acceptLabel: text(v.acceptLabel, DEFAULT_COOKIE_BANNER.acceptLabel, COOKIE_BANNER_LIMITS.label),
    rejectLabel: text(v.rejectLabel, DEFAULT_COOKIE_BANNER.rejectLabel, COOKIE_BANNER_LIMITS.label),
    chooseLabel: text(v.chooseLabel, DEFAULT_COOKIE_BANNER.chooseLabel, COOKIE_BANNER_LIMITS.label),
    policyUrl: v.policyUrl === undefined ? DEFAULT_COOKIE_BANNER.policyUrl : policyUrl(v.policyUrl),
    policyLabel: text(v.policyLabel, DEFAULT_COOKIE_BANNER.policyLabel, COOKIE_BANNER_LIMITS.label),
  }
}

/** Deterministic FNV-1a tag of the banner wording + policy link for Article 7(1) consent proof. */
export function cookieBannerPolicyVersion(settings: Pick<CookieBannerSettings, 'message' | 'policyUrl'>): string {
  const input = `${settings.message}\n${settings.policyUrl}`
  let hash = 0x811C9DC5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `v1:${(hash >>> 0).toString(16).padStart(8, '0')}`
}

/** What the public site payload carries: everything but the code switch, which only the server uses. */
export type PublicCookieBanner = Omit<CookieBannerSettings, 'codeWaitsForConsent'>

export function publicCookieBanner(settings: CookieBannerSettings): PublicCookieBanner {
  const { codeWaitsForConsent: _, ...rest } = settings
  return rest
}

/**
 * Whether the banner applies on this page (browser only): 'always', or 'auto' while the server
 * marked the page as holding custom code back for this visitor.
 */
export function cookieBannerApplies(settings: Pick<CookieBannerSettings, 'mode'> | null | undefined, root?: { hasAttribute(name: string): boolean } | null): boolean {
  const mode = settings?.mode ?? DEFAULT_COOKIE_BANNER.mode
  if (mode === 'off') return false
  if (mode === 'always') return true
  return Boolean(root?.hasAttribute(CONSENT_NEEDED_ATTR))
}
