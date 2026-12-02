import { parseCookies } from 'h3'
import type { H3Event } from 'h3'
import { getSiteSession } from './site-auth'
import { accountsUrl, isTenantHostInCentralMode } from './accounts-origin'
import { forbidden, unauthorized } from './response'

// The single source of truth for server-side session validation.
//
// On a site's own domain under central sign-in (see accounts-origin.ts) the session is a
// *site session* (site-auth.ts) — valid for that one site only. Everywhere else (the
// accounts origin, or a single-site install signing in on its own domain) it's the Better
// Auth session from the same instance (better-auth.ts, getOrCreateBetterAuth) that
// handles /api/auth/**. Both return the same { user, session } shape.
export async function requireSession(event: H3Event) {
  const session = await getAuthSession(event)
  if (!session) {
    throw unauthorized('Authentication required')
  }
  return session
}

// Non-throwing counterpart for routes where auth is optional (public pages that
// vary for logged-in visitors, guest-or-member comments, etc.) — returns null instead of
// throwing when there's no valid session.
// Named getAuthSession (not getSession) to avoid shadowing h3's own built-in
// getSession — Nitro would silently prefer this one over h3's, which is correct
// today but exactly the kind of implicit auto-import collision this project has
// already been bitten by once.
export async function getAuthSession(event: H3Event) {
  if (isTenantHostInCentralMode(event)) return getSiteSession(event)
  // No session cookie, no session — Better Auth would answer the same. Checked first
  // because getting there means building (or rebuilding, every 5 minutes per isolate) the
  // whole Better Auth instance: several D1 reads plus its setup, which every anonymous
  // server render paid through app/middleware/01.session.global.ts's session check.
  if (hasBetterAuthSessionCookie(event)) {
    const auth = await getOrCreateBetterAuth(event)
    const session = await auth.api.getSession({ headers: event.headers })
    if (session) return session
  }
  // Same-origin operator impersonation sets the host-only site-session cookie without a
  // Better Auth cookie; fall back to it when present.
  return getSiteSession(event)
}

// Better Auth's session cookie: `better-auth.session_token`, with a `__Secure-` prefix on
// https (its default cookiePrefix — better-auth.ts doesn't change it). Better Auth also
// reads the `better-auth-session_token` spelling, so this accepts both.
const SESSION_COOKIE_RE = /better-auth[.-]session_token$/

export function hasBetterAuthSessionCookie(event: H3Event): boolean {
  return Object.keys(parseCookies(event)).some(name => SESSION_COOKIE_RE.test(name))
}

/**
 * For account-wide actions — deleting the account, exporting its data, notification
 * preferences, anything that isn't about one site. Under central sign-in these only
 * accept a session on the accounts origin: a site-session cookie from some site's own
 * domain (where that site's admin can run their own scripts) must never be able to act on
 * the account itself.
 */
export async function requireAccountSession(event: H3Event) {
  if (isTenantHostInCentralMode(event)) {
    throw forbidden('Account settings are managed on the accounts site', { accountsUrl: accountsUrl('/account') })
  }
  return requireSession(event)
}
