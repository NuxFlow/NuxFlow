import { useRuntimeConfig } from 'nitropack/runtime'
import type { H3Event } from 'h3'
import { useDb, type Db } from './db'
import { isHostingPlatform } from './hosting-platform'
import { siteSettings } from '@nuxflow/db/schema'
import { and, eq, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { encryptText, decryptText } from './encryption'
import { createIsolateCache } from './isolate-cache'
import { isPrimarySite } from './site-info'
import { kvReadThrough, kvCacheDelete } from './kv-cache'
import type { BatchItem } from 'drizzle-orm/batch'

// Per-isolate cache to prevent redundant D1 lookups on every request. Stores the final,
// already-decrypted value (same shape resolveSetting returns) — safe to keep in isolate
// memory only, same as before the KV layer below was added.
const settingsCache = createIsolateCache<unknown>(30_000)
const MISSING_SETTING = Symbol('missing-setting')

export function clearSettingsCache(): void {
  settingsCache.clear()
}

// Shared KV layer, checked on an isolate-cache miss before falling back to D1 — see
// kv-cache.ts for the full read-through/invalidation design. Deliberately caches the RAW
// (still-encrypted, for a sensitive key) value exactly as stored in D1, never the
// decrypted plaintext, so a sensitive setting is never persisted anywhere beyond D1's own
// ciphertext column and this isolate's own memory — KV here is exactly as sensitive as D1
// already is, not more so.
const SETTINGS_KV_TTL_SECONDS = 3600

function settingsKvKey(siteId: string, key: string): string {
  return `settings:${siteId}:${key}`
}

export const SENSITIVE_SETTING_KEYS = new Set([
  'email.resend_api_key',
  'email.brevo_api_key',
  'email.zepto_api_key',
  'payments.stripe_secret_key',
  'payments.stripe_webhook_secret',
  'payments.ls_api_key',
  'payments.ls_webhook_secret',
  'payments.paddle_api_key',
  // Paddle signs webhooks with HMAC-SHA256 keyed by this shared secret (not an
  // asymmetric keypair — see PaddleProvider.verifyWebhook), so it's exactly as sensitive
  // as the Stripe/LS webhook secrets above and must be encrypted at rest the same way.
  'payments.paddle_webhook_secret',
  'ai.openai_api_key',
  'ai.anthropic_api_key',
  'ai.gemini_api_key',
  'ai.deepseek_api_key',
  // AI Gateway auth token — a Cloudflare API token, exactly as sensitive as the provider
  // API keys above. Empty/unset means an unauthenticated gateway, which is a valid,
  // simpler setup for a single-operator site (see gatewayRequestHeaders() in ai-sdk.ts).
  'ai.gateway_token',
  'push.vapid_private_key',
  // Google Places API key, for the Google Reviews block (server/utils/google-reviews.ts).
  'integrations.google_places_key',
  // Cloudflare Turnstile secret, paired with the site's own integrations.turnstile_site_key (turnstile.ts).
  'integrations.turnstile_secret_key',
  // The platform's Turnstile secret for customer sites (turnstile.ts), Super Admin → Platform.
  'platform.turnstile_secret_key',
  'cloudflare.stream_token',
  'cloudflare.images_token',
  // SMS provider credentials — added proactively ahead of SMS feature implementation
  'sms.twilio_auth_token',
  'sms.vonage_api_secret',
  'sms.brevo_api_key',
  'sms.telnyx_api_key',
  // Social login (Google/GitHub) OAuth client secrets — client IDs are not
  // sensitive (they're visible in the browser's OAuth redirect URL regardless)
  // and are intentionally excluded from this set.
  'auth.google_client_secret',
  // Signing secret of the hosting platform's Stripe webhook (hosting-billing.ts).
  'hosting.stripe_webhook_secret',
  // Cloudflare API token for customers' own domains (hosting-domains.ts).
  'hosting.cf_api_token',
  'auth.github_client_secret',
  // Reads every site's visitor analytics (analytics.ts) — operator's account token.
  'analytics.cf_api_token',
  // Part of the staff appointments feed link's token (appointments.ts).
  'appointments.staff_feed_key',
])

export const SECRET_MASK = '••••••••••••••••'

/**
 * Keys only NuxFlow itself may write — never accepted from the settings PATCH body, a
 * restored backup, or a theme demo.json. `email.inbound_handle` is looked up *by value
 * across every site* to route mail sent to the shared platform domain
 * (inbound-email.ts), so letting a tenant choose it let them claim another tenant's
 * handle and receive that tenant's mail.
 */
/**
 * Env-var fallbacks only the primary site (the operator's own — see sites.is_primary)
 * inherits. Every other site must configure these itself: a tenant falling back to the
 * deployment's Stripe/Lemon Squeezy/Paddle keys would take its customers' payments into
 * the operator's account, and falling back to the operator's email-provider API key would
 * let it send mail from any address that account is verified for. (The Cloudflare
 * `send_email` binding is shared by design, but domain-restricted per site — see
 * email.ts.) AI, media and social-login defaults remain shared deliberately: those are
 * the operator's choice to offer every site, not a way to act as the operator.
 */
export const PLATFORM_ONLY_ENV_KEYS: ReadonlySet<string> = new Set([
  'payments.stripe_secret_key',
  'payments.stripe_webhook_secret',
  'payments.ls_api_key',
  'payments.ls_store_id',
  'payments.ls_webhook_secret',
  'payments.paddle_api_key',
  'payments.paddle_vendor_id',
  'payments.paddle_webhook_secret',
  'email.provider',
  'email.from_address',
  'email.resend_api_key',
  'email.brevo_api_key',
  'email.zepto_api_key',
])

/**
 * Env fallbacks that every site shares on an ordinary install but only the primary site
 * gets while the hosting-platform switch is on (hosting-platform.ts). Sharing the
 * operator's AI keys is fine across sites the operator runs; across paying customers it
 * would put every customer's AI use on the operator's provider bill, uncounted. With
 * these withheld a hosted site falls back to Workers AI (counted as AI credits against its
 * plan, ai-allowance.ts) or uses its own key. The gateway settings go too, so a
 * customer's own-key requests aren't logged in the operator's AI Gateway. The same goes
 * for Cloudflare Stream and Images, billed per minute and per image to the operator's
 * account: a hosted site's images fall through to the shared R2 bucket (counted by the
 * plan's storage limit), and its video goes into the operator's Stream account only through
 * stream.ts, which counts it against the plan's video minutes.
 */
export const HOSTING_PLATFORM_ONLY_ENV_KEYS: ReadonlySet<string> = new Set([
  'ai.provider',
  'ai.openai_api_key',
  'ai.anthropic_api_key',
  'ai.gemini_api_key',
  'ai.deepseek_api_key',
  'ai.ollama_base_url',
  'ai.ollama_model',
  'ai.gateway_id',
  'ai.gateway_token',
  'cloudflare.account_id',
  'cloudflare.stream_token',
  'cloudflare.images_token',
  'cloudflare.images_delivery_url',
  // The env Turnstile secret pairs with the operator's widget; a customer's site key needs its own.
  'integrations.turnstile_secret_key',
])

/** Is the env-var fallback for `key` withheld from a site (see the two key sets above)? */
export async function isEnvFallbackWithheld(db: Db, key: string, isPrimary: boolean): Promise<boolean> {
  if (isPrimary) return false
  if (PLATFORM_ONLY_ENV_KEYS.has(key)) return true
  return HOSTING_PLATFORM_ONLY_ENV_KEYS.has(key) && await isHostingPlatform(db)
}

/**
 * Ollama is only offered where the operator runs the site: on a hosting platform a
 * customer's Ollama URL would have this Worker send requests to any address they type in,
 * and a Worker can't reach anyone's own machine anyway. Off the hosting platform, or on
 * the primary site, it's available as before.
 */
export async function isOllamaAvailable(event: H3Event): Promise<boolean> {
  if (!(await isHostingPlatform(useDb(event)))) return true
  return isPrimarySite(event, event.context.siteId ?? undefined)
}

export const SERVER_MANAGED_SETTING_KEYS: ReadonlySet<string> = new Set([
  'email.inbound_handle',
  // The hosting-platform switch (hosting-platform.ts) — super admin only, never restored.
  'platform.hosting_enabled',
  // "Pause new hosting sign-ups" (hosting-platform.ts) — super admin only.
  'platform.hosting_signups_closed',
  // Sign-up terms link and daily sign-up cap (hosting-platform.ts) — super admin only.
  'platform.hosting_terms_url',
  'platform.hosting_daily_signup_cap',
  // Ended-site automatic cleanup retention in days (hosting-platform.ts) — super admin only.
  'platform.hosting_ended_retention_days',
  // Billing & support options (hosting-platform.ts) — super admin only.
  'platform.hosting_allow_promo_codes',
  'platform.hosting_automatic_tax',
  'platform.hosting_tax_id_collection',
  'platform.support_email',
  'platform.support_url',
  // Outgoing webhooks (outgoing-webhooks.ts) — managed via /api/v1/webhooks with encrypted secrets.
  'webhooks.outgoing',
  // Automatic backup schedule & R2 snapshot index (backup-schedule.ts) — managed via /api/v1/backup/*.
  'backup.schedule',
  'backup.snapshots',
  // Platform-wide daily AI credit cap (ai-allowance.ts) — super admin only.
  'platform.ai_daily_credit_cap',
  'hosting.stripe_webhook_secret',
  // Customers' own domains (hosting-domains.ts): the sites zone, its API token, the CNAME target.
  'hosting.cf_zone_id',
  'hosting.cf_api_token',
  'hosting.custom_domain_target',
  // Visitor analytics API token (analytics.ts), set on Super Admin → Platform.
  'analytics.cf_api_token',
  // Turnstile the platform provides for customer sites (turnstile.ts) — super admin only.
  'platform.turnstile_site_key',
  'platform.turnstile_secret_key',
  'platform.turnstile_updated_at',
  // Which starter site was installed last and the settings it wrote (starters/apply.ts).
  'starters.applied',
  // The shop switch (shop.ts): only through Admin → Shop, which checks the plan includes it,
  // and never restored, as a backup can land on a site whose plan doesn't.
  'shop.enabled',
  // What the chatbot's last complete index sync covered (chatbot-index.ts) — rebuilt, never restored.
  'chatbot.index_stamp',
  // The practitioner's own calendar linked in Admin → Appointments and the busy times read
  // from it (appointment-busy-calendar.ts). Its own key, so saving the appointment hours
  // can never drop it; synced hourly; not restored (the link is private to the account).
  'appointments.busy_calendar',
  // Part of the staff appointments feed's token (appointments.ts), changed by "Make a new link"
  // so a leaked link stops working. Not restored: a restored site gets its own link.
  'appointments.staff_feed_key',
])

/**
 * A site setting as text: a stored string (or number) as-is, anything else — unset, a
 * boolean, an object — as ''. What nearly every setting (keys, ids, URLs, names) wants.
 */
export async function resolveStringSetting(event: H3Event, key: string, envKey?: string): Promise<string> {
  return settingToString(await resolveSetting(event, key, envKey))
}

/**
 * A yes/no site setting. Settings are stored as JSON, and switches have been saved both as
 * `true` and as `'true'` over time, so both count as on; everything else is off.
 */
export async function resolveBooleanSetting(event: H3Event, key: string, envKey?: string): Promise<boolean> {
  return settingToBoolean(await resolveSetting(event, key, envKey))
}

export function settingToString(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

export function settingToBoolean(value: unknown): boolean {
  return value === true || value === 'true'
}

/**
 * Resolves a site setting. Checks the database first, decrypts if sensitive, and falls back
 * to environment variables. The value is whatever JSON was saved — use
 * resolveStringSetting()/resolveBooleanSetting() unless the setting holds structured data.
 */
export async function resolveSetting(event: H3Event, key: string, envKey?: string): Promise<unknown> {
  const siteId = event.context.siteId
  const rc = useRuntimeConfig()

  if (siteId) {
    const cacheKey = `${siteId}:${key}`
    const cached = settingsCache.get(cacheKey)
    if (cached !== undefined) {
      if (cached !== MISSING_SETTING) return cached
    } else {
      try {
        // isolate cache -> KV -> D1. `rawValue` is exactly what's stored in the `value`
        // column (ciphertext for a sensitive key, plaintext otherwise) — decryption always
        // happens below, after this read-through resolves, regardless of which layer
        // answered it, so KV never holds anything D1 doesn't already hold in the same form.
        const rawValue = await kvReadThrough<string>(
          event,
          settingsKvKey(siteId, key),
          SETTINGS_KV_TTL_SECONDS,
          async () => {
            const db = useDb(event)
            const row = await db.query.siteSettings.findFirst({
              where: and(
                eq(siteSettings.siteId, siteId),
                eq(siteSettings.key, key)
              ),
            })
            return (row && row.value !== null && row.value !== '') ? (row.value as string) : null
          },
        )

        if (rawValue !== null) {
          let val = rawValue
          if (SENSITIVE_SETTING_KEYS.has(key)) {
            const secret = rc.betterAuthSecret as string
            try {
              val = await decryptText(val, secret)
            } catch {
              // Value was stored before encryption was enforced (plaintext migration).
              // Use the raw value — next save will encrypt it properly.
              console.warn(`[settings] Could not decrypt ${key}, using raw stored value`)
            }
          }
          settingsCache.set(cacheKey, val)
          return val
        }
        settingsCache.set(cacheKey, MISSING_SETTING)
      } catch (e) {
        console.error(`[settings] Failed to read setting key: ${key}`, e)
      }
    }
  }

  // Fall back to runtimeConfig env variables
  if (envKey) {
    if ((PLATFORM_ONLY_ENV_KEYS.has(key) || HOSTING_PLATFORM_ONLY_ENV_KEYS.has(key))
      && await isEnvFallbackWithheld(useDb(event), key, await isPrimarySite(event, siteId))) return ''
    return rc[envKey] || ''
  }

  return ''
}

// Drizzle query builders implement `.then()` (they're lazy — only executing when
// awaited), which means an `async function` that `return`s one directly gets it
// silently awaited/executed by JS's own thenable-flattening on the way out — defeating
// the whole point of handing back an unexecuted statement to fold into a db.batch().
// Wrapping it in a plain, non-thenable object sidesteps that.
interface PreparedWrite { statement: BatchItem<'sqlite'> }

/**
 * Prepares a single setting write (cache bust, encrypt-if-sensitive, insert vs update
 * vs delete) WITHOUT executing it, so multiple keys can be folded into one db.batch()
 * call by batchSaveSettings() below instead of a separate D1 round trip per key.
 * Returns null when there's nothing to write (the SECRET_MASK "keep existing" case).
 */
async function prepareSettingWrite(event: H3Event, key: string, value: unknown): Promise<PreparedWrite | null> {
  const siteId = event.context.siteId
  if (!siteId) throw badRequest('Missing site ID in context')

  const rc = useRuntimeConfig()
  const db = useDb(event)

  // Clear memory cache entry, and the shared KV entry so other isolates don't keep
  // serving the pre-write value for the rest of SETTINGS_KV_TTL_SECONDS. Deliberately
  // unconditional (runs even for the SECRET_MASK "keep existing" no-op path below,
  // matching the pre-existing isolate-cache-bust behavior this mirrors) — a harmless
  // extra D1 read on the next resolveSetting call for that key, never a correctness
  // issue, since the re-read produces the same value that was already cached.
  settingsCache.delete(`${siteId}:${key}`)
  await kvCacheDelete(event, settingsKvKey(siteId, key))

  // Handle deletion if empty
  if (value === null || value === undefined || value === '') {
    return {
      statement: db.delete(siteSettings)
        .where(and(eq(siteSettings.siteId, siteId), eq(siteSettings.key, key))),
    }
  }

  // If sensitive setting, encrypt
  let finalValue = value
  if (SENSITIVE_SETTING_KEYS.has(key)) {
    if (typeof value !== 'string') {
      throw badRequest(`Sensitive setting ${key} must be a string`)
    }
    // If it's already the mask, do not update (keep existing)
    if (value === SECRET_MASK) {
      return null
    }
    const secret = rc.betterAuthSecret as string
    finalValue = await encryptText(value, secret)
  }

  return {
    statement: db.insert(siteSettings).values({
      id: ulid(),
      siteId,
      key,
      value: finalValue,
    }).onConflictDoUpdate({
      target: [siteSettings.siteId, siteSettings.key],
      set: { value: finalValue, updatedAt: sql`(datetime('now'))` },
    }),
  }
}

/**
 * Saves a setting for a site. Encrypts if marked sensitive.
 */
export async function saveSetting(event: H3Event, key: string, value: unknown): Promise<void> {
  const prepared = await prepareSettingWrite(event, key, value)
  if (prepared) await prepared.statement
}

/**
 * Saves multiple settings for a site as a single atomic D1 batch — either every key
 * lands or none do, and it's one D1 round trip instead of one (or two, counting the
 * existing-row lookup) per key. Prefer this over calling saveSetting() in a loop
 * whenever more than one key changes together (e.g. the admin settings save route),
 * so a transient failure partway through can't leave some keys saved and others not
 * while the audit log claims the whole batch changed.
 */
export async function batchSaveSettings(event: H3Event, entries: [string, unknown][]): Promise<void> {
  if (entries.length === 0) return

  // The per-key existing-row lookups are independent reads with nothing to race
  // against each other, so they run in parallel; only the resulting writes need to
  // land together atomically.
  const prepared = await Promise.all(entries.map(([key, value]) => prepareSettingWrite(event, key, value)))
  const statements = prepared
    .filter((p): p is PreparedWrite => p !== null)
    .map(p => p.statement)
  if (statements.length === 0) return

  const db = useDb(event)
  await db.batch(statements as [typeof statements[number], ...typeof statements])
}
