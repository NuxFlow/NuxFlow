import type { H3Event } from 'h3'
import { and, count, eq, sql } from 'drizzle-orm'
import { hostingSubscriptions, siteSettings, sites } from '@nuxflow/db/schema'
import { useDb, type Db } from './db'
import { createIsolateCache } from './isolate-cache'
import { isMemberPool } from './control-plane'

/**
 * "Run this install as a hosting platform" — one switch, off by default, stored as a
 * setting on the primary site (the operator's own). Off, a single-site or self-hosted
 * install never meets hosting plans: every site is on the built-in unlimited plan, the
 * plan alerts don't run, and Super Admin → Plans/Usage are hidden (their APIs 404). On,
 * plans and limits apply and the hosting pages appear.
 *
 * Server-managed (SERVER_MANAGED_SETTING_KEYS): only `PUT /api/v1/admin/platform`
 * (super admin) writes it — never the settings PATCH, a backup, or a theme demo, so a
 * primary-site admin who isn't the operator can't flip it and a restore can't carry it
 * to another deployment.
 */
export const HOSTING_PLATFORM_SETTING_KEY = 'platform.hosting_enabled'

// Read on every plan lookup, so cached per isolate; other isolates notice a change
// within the TTL, the isolate that made it immediately.
const cache = createIsolateCache<boolean>(60_000)

export function clearHostingPlatformCache(): void {
  cache.clear()
}

export async function isHostingPlatform(db: Db): Promise<boolean> {
  // Pools only exist on a hosting platform, and a pool has no primary site to hold the switch.
  if (isMemberPool()) return true
  const cached = cache.get('enabled')
  if (cached !== undefined) return cached
  const [row] = await db.select({ value: siteSettings.value })
    .from(siteSettings)
    .innerJoin(sites, eq(sites.id, siteSettings.siteId))
    .where(and(eq(sites.isPrimary, true), eq(siteSettings.key, HOSTING_PLATFORM_SETTING_KEY)))
    .limit(1)
  const enabled = row?.value === true || row?.value === 'true'
  cache.set('enabled', enabled)
  return enabled
}

/**
 * "Pause new hosting sign-ups" — also server-managed, on the primary site, set from Super
 * Admin → Platform. Stored as *closed* so that unset (every install so far) means open.
 * It only stops new accounts and new checkouts on the sign-up page: existing customers
 * keep My hosting, billing, plan changes and their domains.
 */
export const HOSTING_SIGNUPS_CLOSED_KEY = 'platform.hosting_signups_closed'

export async function hostingSignupsOpen(db: Db): Promise<boolean> {
  const cached = cache.get('signupsOpen')
  if (cached !== undefined) return cached
  const [row] = await db.select({ value: siteSettings.value })
    .from(siteSettings)
    .innerJoin(sites, eq(sites.id, siteSettings.siteId))
    .where(and(eq(sites.isPrimary, true), eq(siteSettings.key, HOSTING_SIGNUPS_CLOSED_KEY)))
    .limit(1)
  const open = !(row?.value === true || row?.value === 'true')
  cache.set('signupsOpen', open)
  return open
}

/**
 * Two more sign-up guards, both optional and server-managed on the primary site (Super
 * Admin → Platform → Customer sign-up):
 * - a terms link: when set, the sign-up page asks people to agree to it, the checkout
 *   refuses without that, and Stripe keeps the acceptance on the checkout's metadata;
 * - a daily cap on new sign-ups started (checkouts begun in the last 24 hours), so a burst
 *   of abuse can't open hundreds of checkouts and sites while nobody is watching.
 */
export const HOSTING_TERMS_URL_KEY = 'platform.hosting_terms_url'
export const HOSTING_DAILY_SIGNUP_CAP_KEY = 'platform.hosting_daily_signup_cap'
/** Days an ended/paused hosted site is kept before automatic nightly deletion (null = keep forever). */
export const HOSTING_ENDED_RETENTION_DAYS_KEY = 'platform.hosting_ended_retention_days'
export const HOSTING_ALLOW_PROMO_CODES_KEY = 'platform.hosting_allow_promo_codes'
export const HOSTING_AUTOMATIC_TAX_KEY = 'platform.hosting_automatic_tax'
export const HOSTING_TAX_ID_COLLECTION_KEY = 'platform.hosting_tax_id_collection'
export const PLATFORM_SUPPORT_EMAIL_KEY = 'platform.support_email'
export const PLATFORM_SUPPORT_URL_KEY = 'platform.support_url'
export const MIN_ENDED_RETENTION_DAYS = 7
export const MAX_ENDED_RETENTION_DAYS = 3650

export interface HostingPlatformOptions {
  termsUrl: string | null
  dailyCap: number | null
  endedSiteRetentionDays: number | null
  allowPromoCodes: boolean
  automaticTax: boolean
  taxIdCollection: boolean
  supportEmail: string | null
  supportUrl: string | null
}

const optionsCache = createIsolateCache<HostingPlatformOptions>(60_000)

export async function hostingSignupOptions(db: Db): Promise<{ termsUrl: string | null; dailyCap: number | null }> {
  const all = await hostingPlatformOptions(db)
  return { termsUrl: all.termsUrl, dailyCap: all.dailyCap }
}

export async function hostingEndedRetentionDays(db: Db): Promise<number | null> {
  const all = await hostingPlatformOptions(db)
  return all.endedSiteRetentionDays
}

export async function hostingBillingOptions(db: Db): Promise<{ allowPromoCodes: boolean; automaticTax: boolean; taxIdCollection: boolean }> {
  const all = await hostingPlatformOptions(db)
  return { allowPromoCodes: all.allowPromoCodes, automaticTax: all.automaticTax, taxIdCollection: all.taxIdCollection }
}

export async function platformSupportOptions(db: Db): Promise<{ supportEmail: string | null; supportUrl: string | null }> {
  const all = await hostingPlatformOptions(db)
  return { supportEmail: all.supportEmail, supportUrl: all.supportUrl }
}

async function hostingPlatformOptions(db: Db): Promise<HostingPlatformOptions> {
  const cached = optionsCache.get('options')
  if (cached) return cached
  const rows = await db.select({ key: siteSettings.key, value: siteSettings.value })
    .from(siteSettings)
    .innerJoin(sites, eq(sites.id, siteSettings.siteId))
    .where(and(
      eq(sites.isPrimary, true),
      sql`${siteSettings.key} in (${HOSTING_TERMS_URL_KEY}, ${HOSTING_DAILY_SIGNUP_CAP_KEY}, ${HOSTING_ENDED_RETENTION_DAYS_KEY}, ${HOSTING_ALLOW_PROMO_CODES_KEY}, ${HOSTING_AUTOMATIC_TAX_KEY}, ${HOSTING_TAX_ID_COLLECTION_KEY}, ${PLATFORM_SUPPORT_EMAIL_KEY}, ${PLATFORM_SUPPORT_URL_KEY})`,
    ))
  const map = new Map(rows.map(r => [r.key, r.value]))
  const terms = map.get(HOSTING_TERMS_URL_KEY)
  const cap = Number(map.get(HOSTING_DAILY_SIGNUP_CAP_KEY))
  const retention = Number(map.get(HOSTING_ENDED_RETENTION_DAYS_KEY))
  const promoRaw = map.get(HOSTING_ALLOW_PROMO_CODES_KEY)
  const taxRaw = map.get(HOSTING_AUTOMATIC_TAX_KEY)
  const taxIdRaw = map.get(HOSTING_TAX_ID_COLLECTION_KEY)
  const supportEmailRaw = map.get(PLATFORM_SUPPORT_EMAIL_KEY)
  const supportUrlRaw = map.get(PLATFORM_SUPPORT_URL_KEY)
  const options: HostingPlatformOptions = {
    termsUrl: typeof terms === 'string' && /^https?:\/\//.test(terms) ? terms : null,
    dailyCap: Number.isInteger(cap) && cap > 0 ? cap : null,
    endedSiteRetentionDays: Number.isInteger(retention) && retention >= MIN_ENDED_RETENTION_DAYS && retention <= MAX_ENDED_RETENTION_DAYS ? retention : null,
    // Promo codes default to enabled unless explicitly set to false.
    allowPromoCodes: promoRaw === undefined ? true : !(promoRaw === false || promoRaw === 'false'),
    automaticTax: taxRaw === true || taxRaw === 'true',
    taxIdCollection: taxIdRaw === true || taxIdRaw === 'true',
    supportEmail: typeof supportEmailRaw === 'string' && supportEmailRaw.includes('@') ? supportEmailRaw.trim() : null,
    supportUrl: typeof supportUrlRaw === 'string' && /^https?:\/\//.test(supportUrlRaw) ? supportUrlRaw.trim() : null,
  }
  optionsCache.set('options', options)
  return options
}

export function clearHostingSignupOptionsCache(): void {
  optionsCache.clear()
}

/** 403 `data.code: 'hosting_signups_busy'` once today's cap of new sign-ups is reached. */
export async function assertHostingSignupCapacity(db: Db): Promise<void> {
  const { dailyCap } = await hostingSignupOptions(db)
  if (!dailyCap) return
  const [row] = await db.select({ n: count() }).from(hostingSubscriptions)
    .where(sql`datetime(${hostingSubscriptions.createdAt}) > datetime('now', '-1 day') AND ${hostingSubscriptions.status} != 'incomplete_expired'`)
  if ((row?.n ?? 0) >= dailyCap) {
    throw httpError({ status: 403, message: "We've reached today's limit for new sign-ups. Please try again tomorrow.", data: { code: 'hosting_signups_busy' } })
  }
}

/** 403 `data.code: 'hosting_signups_closed'` while the operator has paused sign-ups. */
export async function assertHostingSignupsOpen(db: Db): Promise<void> {
  if (await hostingSignupsOpen(db)) return
  throw httpError({ status: 403, message: 'New sign-ups are paused at the moment. Please check back soon.', data: { code: 'hosting_signups_closed' } })
}

/** 404 unless the switch is on — for routes that only exist on a hosting platform. */
export async function requireHostingPlatform(event: H3Event): Promise<void> {
  if (!(await isHostingPlatform(useDb(event)))) throw notFound()
}
