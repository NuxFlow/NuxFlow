import type { H3Event } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import { isEnvFallbackWithheld, resolveStringSetting } from './settings'
import { useDb } from './db'
import { isPrimarySite } from './site-info'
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

/**
 * The check for a site's own public forms (contact, forms, bookings, RSVPs, passes, mailing
 * list, shop, appointments, enquiries, chat). Only enforced when *this site* has both a
 * site key and a secret: the widget only renders with the site's key, so enforcing without
 * one refused every visitor (QA BUG-050). Sign-in uses verifyTurnstile() with its own rules.
 */
export async function passesSiteTurnstile(event: H3Event, token: string | null | undefined): Promise<boolean> {
  if (!(await resolveStringSetting(event, 'integrations.turnstile_site_key'))) return true
  const secret = await getTurnstileSecret(event)
  if (!secret) return true
  return verifyTurnstile(secret, token ?? '', getClientIp(event) ?? undefined)
}
