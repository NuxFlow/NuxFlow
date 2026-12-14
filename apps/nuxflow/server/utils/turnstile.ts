import type { H3Event } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import { isEnvFallbackWithheld, resolveStringSetting } from './settings'
import { useDb } from './db'
import { getSiteInfo, isPrimarySite } from './site-info'
import { isHostingPlatform } from './hosting-platform'
import { hostingSitesDomain } from './hosting-billing'
import { getPlatformSetting } from './control-plane'
import { createIsolateCache } from './isolate-cache'
import { PAGE_CACHE_TTL_SECONDS } from './page-cache'
import { getClientIp } from './client-ip'

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
const SITEVERIFY_TIMEOUT_MS = 10_000

/** Where a site's Turnstile secret is kept (Settings → Integrations, encrypted). */
export const TURNSTILE_SECRET_SETTING = 'integrations.turnstile_secret_key'

/**
 * The deployment-wide backup secret: `NUXT_TURNSTILE_SECRET_KEY`, or the older
 * `CLOUDFLARE_TURNSTILE_SECRET_KEY` name, which existing installs still use.
 */
export function envTurnstileSecret(): string {
  return (useRuntimeConfig().turnstileSecretKey as string) || process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY || ''
}

/**
 * A site's Turnstile secret, or null when it has none. A secret only works with the site
 * key of the same widget, so it is set next to the site key in Settings → Integrations.
 * The env var is a backup, withheld from customer sites while the hosting platform is on
 * (HOSTING_PLATFORM_ONLY_ENV_KEYS): it pairs with the operator's widget, not theirs.
 * The one place it's read, so forms, sign-in and the setup checklist can't disagree.
 */
export async function getTurnstileSecret(event: H3Event): Promise<string | null> {
  const stored = await resolveStringSetting(event, TURNSTILE_SECRET_SETTING)
  if (stored) return stored
  const fromEnv = envTurnstileSecret()
  if (!fromEnv) return null
  const withheld = await isEnvFallbackWithheld(useDb(event), TURNSTILE_SECRET_SETTING, await isPrimarySite(event, event.context.siteId))
  return withheld ? null : fromEnv
}

/**
 * Checks a Turnstile token against `secret` (from getTurnstileSecret()). Turnstile is opt-in: with no secret
 * there's nothing to check against, so every token passes (the setup checklist flags a
 * site key without a secret). Once it is configured, anything short of a clear
 * `success: true` — an error page, a timeout, a network failure — counts as a failed check.
 */
export async function verifyTurnstile(secret: string | null, token: string, ip?: string): Promise<boolean> {
  if (!secret) return true

  const fd = new FormData()
  fd.append('secret', secret)
  fd.append('response', token)
  if (ip) fd.append('remoteip', ip)

  try {
    const res = await fetch(SITEVERIFY_URL, {
      method: 'POST',
      body: fd,
      signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS),
    })
    if (!res.ok) {
      console.error(`[turnstile] siteverify answered ${res.status}`)
      return false
    }
    const json = await res.json() as { success?: boolean }
    return json.success === true
  } catch (err) {
    console.error('[turnstile] siteverify failed', err)
    return false
  }
}

// ── Turnstile the platform provides for customer sites ───────────────────────────────

/**
 * Super Admin → Platform: one widget of the operator's, whose hostnames include the hosting
 * sites domain. Cloudflare counts a hostname's subdomains in, so it covers every customer
 * site on that domain with nothing to set up per site. Primary-site settings, copied to
 * member pools (POOL_PLATFORM_SETTINGS).
 */
export const PLATFORM_TURNSTILE_SITE_KEY = 'platform.turnstile_site_key'
export const PLATFORM_TURNSTILE_SECRET_KEY = 'platform.turnstile_secret_key'
/** When the pair last changed (ISO), for PLATFORM_TURNSTILE_GRACE_MS. */
export const PLATFORM_TURNSTILE_UPDATED_KEY = 'platform.turnstile_updated_at'

/**
 * How long after a change the platform pair is shown but not yet enforced. Cached pages
 * (up to PAGE_CACHE_TTL_SECONDS) still carry the old site key or none, and clearing every
 * customer site's cache at once doesn't scale, so the check waits until they've refreshed.
 */
export const PLATFORM_TURNSTILE_GRACE_MS = (PAGE_CACHE_TTL_SECONDS + 5 * 60) * 1000

interface PlatformTurnstile { siteKey: string; secret: string; updatedAt: number }
const platformTurnstileCache = createIsolateCache<PlatformTurnstile | null>(60_000, 1)

/** Forget the cached platform pair (Platform save, a pool receiving settings). */
export function clearPlatformTurnstileCache(): void {
  platformTurnstileCache.clear()
}

async function platformTurnstile(event: H3Event): Promise<PlatformTurnstile | null> {
  const cached = platformTurnstileCache.get('pair')
  if (cached !== undefined) return cached
  const db = useDb(event)
  const [siteKey, secret, updatedAt] = await Promise.all([
    getPlatformSetting(db, PLATFORM_TURNSTILE_SITE_KEY),
    getPlatformSetting(db, PLATFORM_TURNSTILE_SECRET_KEY),
    getPlatformSetting(db, PLATFORM_TURNSTILE_UPDATED_KEY),
  ])
  const pair = siteKey && secret ? { siteKey, secret, updatedAt: Date.parse(updatedAt ?? '') || 0 } : null
  platformTurnstileCache.set('pair', pair)
  return pair
}

/** Is `domain` the hosting sites domain or one of its subdomains — what the platform widget covers? */
export function onSitesDomain(domain: string, sitesDomain: string): boolean {
  const host = domain.toLowerCase()
  return !!sitesDomain && (host === sitesDomain || host.endsWith(`.${sitesDomain}`))
}

/** The Turnstile a site's public forms use. `fromPlatform` = the operator's pair. */
export interface SiteTurnstile {
  siteKey: string
  secret: string | null
  fromPlatform: boolean
  /** False during the platform pair's grace period: shown, not yet required. */
  enforced: boolean
}

/**
 * The Turnstile pair for a site's own forms, or null for none: the site's own site key
 * (with its secret, which may be missing — the checklist flags that), else, for a customer
 * site on a hosting platform, the platform's pair — but only while the site's address is on
 * the sites domain, because on a customer's own domain the widget would fail to load and
 * every submission would be refused.
 */
export async function getSiteTurnstile(event: H3Event): Promise<SiteTurnstile | null> {
  const ownKey = await resolveStringSetting(event, 'integrations.turnstile_site_key')
  if (ownKey) {
    const secret = await getTurnstileSecret(event)
    return { siteKey: ownKey, secret, fromPlatform: false, enforced: !!secret }
  }
  const host = await hostTurnstile(event)
  if (host?.status !== 'active') return null
  const { pair } = host
  return { siteKey: pair.siteKey, secret: pair.secret, fromPlatform: true, enforced: Date.now() - pair.updatedAt >= PLATFORM_TURNSTILE_GRACE_MS }
}

async function hostTurnstile(event: H3Event): Promise<{ status: 'active' | 'own-domain'; pair: PlatformTurnstile } | null> {
  const siteId = event.context.siteId
  if (!siteId) return null
  if (!(await isHostingPlatform(useDb(event)))) return null
  const site = await getSiteInfo(event, siteId)
  if (!site || site.isPrimary) return null
  const pair = await platformTurnstile(event)
  if (!pair) return null
  return { status: onSitesDomain(site.domain, hostingSitesDomain()) ? 'active' : 'own-domain', pair }
}

/**
 * For a customer site's Settings: does the platform's check cover its forms (`active`),
 * or would it, but the site now uses its own domain (`own-domain`)? Null otherwise.
 */
export async function hostTurnstileStatus(event: H3Event): Promise<'active' | 'own-domain' | null> {
  return (await hostTurnstile(event))?.status ?? null
}

/**
 * The check for a site's own public forms (contact, forms, bookings, RSVPs, passes, mailing
 * list, shop, appointments, enquiries, chat). Only enforced when the site's pair
 * (getSiteTurnstile()) has a site key and a secret: the widget only renders with a site key,
 * so enforcing without one refused every visitor (QA BUG-050). Sign-in uses
 * verifyTurnstile() with its own rules.
 */
export async function passesSiteTurnstile(event: H3Event, token: string | null | undefined): Promise<boolean> {
  const turnstile = await getSiteTurnstile(event)
  if (!turnstile?.secret || !turnstile.enforced) return true
  return verifyTurnstile(turnstile.secret, token ?? '', getClientIp(event) ?? undefined)
}
