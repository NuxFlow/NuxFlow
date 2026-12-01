import { getHeader } from 'h3'
import type { H3Event } from 'h3'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { accounts, notifications, sites } from '@nuxflow/db/schema'
import { useDb, type Db } from './db'
import { createSystemEvent } from './system-event'
import { getCfEnv, getExecutionContext, waitUntil, getFallbackEnv } from './cf-env'
import { sendNotification } from './notify'
import { getSiteInfo } from './site-info'
import { getSiteBranding } from './accounts-sites'

/**
 * Security alerts — emails (always, regardless of preferences — see NOTIFICATION_TYPES in
 * notify.ts) plus in-app/push notices when something sensitive happens on an account.
 *
 * `/api/auth/**` bypasses multi-site resolution (02.multi-site.ts) — and under central
 * sign-in runs on the accounts origin, which is no site at all — so these resolve a site
 * themselves (see resolveSiteIdForHost) and run on a system event scoped to it.
 */

export async function resolveSiteIdForHost(db: Db, host: string): Promise<string | null> {
  const hostname = host.split(':')[0]!.toLowerCase()
  const site = await db.query.sites.findFirst({
    where: inArray(sites.domain, [host, hostname]),
    columns: { id: true },
  })
  if (site) return site.id
  // No site answers on this host — the accounts origin (central sign-in), or a
  // single-site install reached on another hostname. Account-level alerts belong to the
  // operator's own site then: the primary one, else the only one.
  const primary = await db.query.sites.findFirst({ where: eq(sites.isPrimary, true), columns: { id: true } })
  if (primary) return primary.id
  const all = await db.query.sites.findMany({ columns: { id: true }, limit: 2 })
  return all.length === 1 ? all[0]!.id : null
}

/** A system event for the site the given request's Host belongs to, or null. */
export async function siteEventForRequest(event: H3Event): Promise<H3Event | null> {
  const host = getHeader(event, 'host') ?? ''
  const siteId = event.context.siteId ?? await resolveSiteIdForHost(useDb(event), host)
  if (!siteId) return null
  // The site's own domain, not the request's — on the accounts origin those differ, and
  // email defaults (sender address, absolute links) are derived from this host.
  const site = await getSiteInfo(event, siteId)
  return createSystemEvent({
    env: getCfEnv(event) ?? getFallbackEnv(),
    ctx: getExecutionContext(event) ?? undefined,
    siteId,
    host: site?.domain ?? host.split(':')[0],
  })
}

/** "Chrome on Windows" — coarse on purpose; version bumps must not look like a new device. */
export function describeUserAgent(ua: string | null | undefined): { browser: string; os: string } {
  const s = ua ?? ''
  const browser = /edg\//i.test(s) ? 'Edge'
    : /opr\/|opera/i.test(s) ? 'Opera'
      : /firefox\//i.test(s) ? 'Firefox'
        : /chrome\/|crios\//i.test(s) ? 'Chrome'
          : /safari\//i.test(s) ? 'Safari'
            : 'an unknown browser'
  const os = /windows/i.test(s) ? 'Windows'
    : /iphone|ipad|ios/i.test(s) ? 'iOS'
      : /mac os x|macintosh/i.test(s) ? 'macOS'
        : /android/i.test(s) ? 'Android'
          : /linux/i.test(s) ? 'Linux'
            : 'an unknown system'
  return { browser, os }
}

/** The header the accounts login page sends with the site the person is signing in to. */
export const SIGN_IN_SITE_HEADER = 'x-nuxflow-signin-site'

/**
 * "NewPTest (photo.nuxflow.dev)" — the site someone was on their way to when they signed
 * in on the accounts origin, so an account-level alert (sent as the platform's primary
 * site) still says which site it was about. Only ever wording: the header comes from the
 * browser, so it never changes which site sends the alert or where it's stored. Null when
 * it's missing, isn't a site, or is the site the alert is sent as anyway.
 */
export async function signInDestination(event: H3Event, alertSiteId: string): Promise<string | null> {
  const raw = getHeader(event, SIGN_IN_SITE_HEADER)
  if (!raw || !/^[\w-]{1,64}$/.test(raw) || raw === alertSiteId) return null
  try {
    const site = await getSiteBranding(event, raw)
    return site ? `${site.name} (${site.domain})` : null
  }
  catch {
    return null
  }
}

function nowUtc(): string {
  return `${new Date().toISOString().replace('T', ' ').slice(0, 16)} UTC`
}

export async function sendSecurityAlert(siteEvent: H3Event, userId: string, type: string, title: string, body: string, data?: Record<string, unknown>): Promise<void> {
  await sendNotification({
    siteId: siteEvent.context.siteId as string,
    userId,
    type,
    title,
    body,
    data,
    sendEmailNotification: true,
    sendPush: true,
    // Where to check (and change) sign-in methods: the person's own account page.
    pushUrl: '/account',
    actionLabel: 'Review your account',
  }, siteEvent)
}

/**
 * Alerts on a sign-in from a browser/OS/country combination this user hasn't signed in
 * from before. The notifications table doubles as the device history (same dedupe trick
 * as stale-content-scan.ts), so no schema is needed for it. A user's very first recorded
 * sign-in only gets a silent in-app entry — there's nothing to compare it against, and
 * every invitee's first login would otherwise email them a scary alert.
 */
export async function alertOnNewSignIn(requestEvent: H3Event, session: { userId: string; userAgent?: string | null; ipAddress?: string | null }): Promise<void> {
  const siteEvent = await siteEventForRequest(requestEvent)
  if (!siteEvent) return
  const db = useDb(siteEvent)

  const { browser, os } = describeUserAgent(session.userAgent)
  const country = getHeader(requestEvent, 'cf-ipcountry') ?? ''
  const fingerprint = `${browser}|${os}|${country}`
  const type = 'security.new_sign_in'

  const [seenDevice, seenAny] = await Promise.all([
    db.select({ id: notifications.id }).from(notifications)
      .where(and(eq(notifications.userId, session.userId), eq(notifications.type, type), sql`json_extract(${notifications.data}, '$.fingerprint') = ${fingerprint}`))
      .limit(1),
    db.select({ id: notifications.id }).from(notifications)
      .where(and(eq(notifications.userId, session.userId), eq(notifications.type, type)))
      .limit(1),
  ])
  if (seenDevice.length) return

  const where = [country && `country ${country}`, session.ipAddress && `IP ${session.ipAddress}`].filter(Boolean).join(', ')
  const firstEver = !seenAny.length
  const destination = await signInDestination(requestEvent, siteEvent.context.siteId as string)
  await sendNotification({
    siteId: siteEvent.context.siteId as string,
    userId: session.userId,
    type,
    title: 'New sign-in to your account',
    body: `Someone signed in to your account${destination ? ` to use ${destination}` : ''} from ${browser} on ${os}${where ? ` (${where})` : ''} at ${nowUtc()}.`,
    data: { fingerprint, ipAddress: session.ipAddress ?? null },
    sendEmailNotification: !firstEver,
    sendPush: !firstEver,
    pushUrl: '/account',
    actionLabel: 'Review your account',
  }, siteEvent)
}

/** Better Auth endpoints whose success is itself a security event, keyed by pathname. */
export const AUTH_PATH_ALERTS: Record<string, { type: string; title: string; body: string }> = {
  // Fired from onPasswordReset in better-auth.ts (the resetting user isn't signed in, so
  // the middleware's session lookup can't see them).
  '/api/auth/reset-password': {
    type: 'security.password_changed',
    title: 'Your password was reset',
    body: 'The password for your account was reset using an emailed reset link, and all other sessions were signed out.',
  },
  // Sent to the current address while it's still the account's: the change only happens
  // when the new address is confirmed, so the real owner hears before anything moves.
  '/api/auth/change-email': {
    type: 'security.email_change',
    title: 'Your email address is being changed',
    body: 'Someone signed in to your account asked to change its email address. It changes only when the new address is confirmed. If this wasn\'t you, change your password now and sign out your other devices.',
  },
  '/api/auth/two-factor/verify-totp': {
    type: 'security.two_factor',
    title: 'Two-step sign-in was turned on',
    body: 'Signing in to your account with a password now asks for a code from your authenticator app.',
  },
  '/api/auth/two-factor/disable': {
    type: 'security.two_factor',
    title: 'Two-step sign-in was turned off',
    body: 'Signing in to your account no longer asks for a code from your authenticator app.',
  },
  '/api/auth/two-factor/generate-backup-codes': {
    type: 'security.two_factor',
    title: 'New backup codes were made',
    body: 'New backup codes for two-step sign-in were made for your account; the old ones no longer work.',
  },
  '/api/auth/change-password': {
    type: 'security.password_changed',
    title: 'Your password was changed',
    body: 'The password for your account was just changed.',
  },
  '/api/auth/passkey/verify-registration': {
    type: 'security.passkey_added',
    title: 'A passkey was added to your account',
    body: 'A new passkey can now be used to sign in to your account.',
  },
  '/api/auth/passkey/register': {
    type: 'security.passkey_added',
    title: 'A passkey was added to your account',
    body: 'A new passkey can now be used to sign in to your account.',
  },
  '/api/auth/unlink-account': {
    type: 'security.account_linked',
    title: 'A sign-in method was disconnected',
    body: 'A Google or GitHub account was disconnected from your account and can no longer be used to sign in.',
  },
  '/api/auth/passkey/delete-passkey': {
    type: 'security.passkey_removed',
    title: 'A passkey was removed from your account',
    body: 'A passkey was removed and can no longer be used to sign in.',
  },
}

export async function alertForAuthPath(requestEvent: H3Event, userId: string, pathname: string): Promise<void> {
  const alert = AUTH_PATH_ALERTS[pathname]
  if (!alert) return
  const siteEvent = await siteEventForRequest(requestEvent)
  if (!siteEvent) return
  const { browser, os } = describeUserAgent(getHeader(requestEvent, 'user-agent'))
  await sendSecurityAlert(siteEvent, userId, alert.type, alert.title, `${alert.body} This happened from ${browser} on ${os} at ${nowUtc()}.`)
}

const PROVIDER_NAMES: Record<string, string> = { google: 'Google', github: 'GitHub' }

/**
 * A Google or GitHub account was connected to an account that already had another way to
 * sign in (from Better Auth's account create hook). A brand-new sign-up through Google has
 * only that one account, so it isn't reported: there's nothing else for it to take over.
 */
export async function alertOnAccountLinked(requestEvent: H3Event, userId: string, providerId: string): Promise<void> {
  if (providerId === 'credential') return
  const others = await useDb(requestEvent).select({ id: accounts.id }).from(accounts).where(eq(accounts.userId, userId)).limit(2)
  if (others.length < 2) return
  const siteEvent = await siteEventForRequest(requestEvent)
  if (!siteEvent) return
  const provider = PROVIDER_NAMES[providerId] ?? providerId
  const { browser, os } = describeUserAgent(getHeader(requestEvent, 'user-agent'))
  await sendSecurityAlert(siteEvent, userId, 'security.account_linked', `${provider} was connected to your account`,
    `Your ${provider} account can now be used to sign in. This happened from ${browser} on ${os} at ${nowUtc()}. If this wasn't you, disconnect it on your account page and change your password.`)
}

/** For routes that already run with a site context (/api/v1/**). Background, never throws. */
export function alertInBackground(event: H3Event, userId: string, type: string, title: string, body: string): void {
  waitUntil(event, sendSecurityAlert(event, userId, type, title, body)
    .catch(err => console.error(`[security-alerts] ${type} failed:`, err)))
}

export function alertRoleChanged(event: H3Event, targetUserId: string, before: string | undefined, after: string): void {
  const roleLabel = (r: string) => r.replace('_', ' ')
  alertInBackground(
    event,
    targetUserId,
    'security.role_changed',
    'Your role was changed',
    before
      ? `Your role on this site changed from ${roleLabel(before)} to ${roleLabel(after)} at ${nowUtc()}.`
      : `You were given the ${roleLabel(after)} role on this site at ${nowUtc()}.`,
  )
}
