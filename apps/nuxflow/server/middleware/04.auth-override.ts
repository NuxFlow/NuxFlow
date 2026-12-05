import { toWebRequest, defineEventHandler, getRequestHeaders, getRequestURL, sendRedirect } from 'h3'
import { rateLimit } from '../utils/rate-limit'
import { authRequestContext } from '../utils/auth-request-context'
import { AUTH_PATH_ALERTS, alertForAuthPath } from '../utils/security-alerts'
import { waitUntil } from '../utils/cf-env'
import { readVerifyTokenClaims, verifyEmailDecision, verifySignInUrl } from '../utils/verify-email-gate'

// Rate limits for the specific auth sub-paths that are meaningful brute-force /
// abuse targets. Deliberately narrow — session checks (get-session) and OAuth
// callbacks fire on every page load and aren't throttled here. Better Auth's
// own built-in rateLimit is disabled (see better-auth.ts) because its default
// storage is in-memory per Worker isolate, which doesn't hold up across
// Cloudflare's isolate churn; this reuses the same D1-backed rateLimit() utility
// already used elsewhere in the app for consistent, cross-isolate limits.
const AUTH_RATE_LIMITS: Record<string, { limit: number; windowMs: number }> = {
  '/api/auth/sign-in/email': { limit: 10, windowMs: 10 * 60_000 },
  '/api/auth/request-password-reset': { limit: 3, windowMs: 15 * 60_000 },
  '/api/auth/reset-password': { limit: 10, windowMs: 15 * 60_000 },
  // WebAuthn itself isn't brute-forceable (the challenge is single-use and the private key
  // never leaves the authenticator), so these two aren't a brute-force target the way the
  // paths above are. They're throttled anyway because challenge generation still does real
  // work (a DB round trip to look up the user's registered credentials for
  // generate-authenticate-options, and a session lookup for generate-register-options) —
  // unthrottled, an attacker could use them for isolate/D1 load amplification. The limit is
  // generous (per-minute, not per-hour) since a legitimate passkey flow can retry a few
  // times in quick succession (cancelled browser prompt, switching authenticators, etc.).
  '/api/auth/passkey/generate-register-options': { limit: 30, windowMs: 60_000 },
  '/api/auth/passkey/generate-authenticate-options': { limit: 30, windowMs: 60_000 },
  // 2FA verification (6-digit TOTP / backup codes) and password-gated 2FA mutations.
  '/api/auth/two-factor/verify-totp': { limit: 10, windowMs: 10 * 60_000 },
  '/api/auth/two-factor/verify-backup-code': { limit: 10, windowMs: 10 * 60_000 },
  '/api/auth/two-factor/enable': { limit: 10, windowMs: 10 * 60_000 },
  '/api/auth/two-factor/disable': { limit: 10, windowMs: 10 * 60_000 },
  '/api/auth/two-factor/generate-backup-codes': { limit: 10, windowMs: 10 * 60_000 },
  '/api/auth/two-factor/get-totp-uri': { limit: 10, windowMs: 10 * 60_000 },
  '/api/auth/change-password': { limit: 10, windowMs: 15 * 60_000 },
  '/api/auth/change-email': { limit: 3, windowMs: 15 * 60_000 },
}

// Intercepts all /api/auth/** requests BEFORE route handlers run.
// This guarantees our Better Auth instance (with allowedHosts for multi-domain
// OAuth) handles auth regardless of module-route registration order in Nitro.
export default defineEventHandler(async (event) => {
  // Match on the pathname only — the full path includes the query string, so keying the
  // lookup on it let `/api/auth/sign-in/email?x=1` miss every limit below while Better
  // Auth's own router (which ignores the query string) still handled it normally.
  // Trailing slashes are trimmed for the same reason.
  const pathname = getRequestURL(event).pathname.replace(/\/+$/, '')
  if (!pathname.startsWith('/api/auth')) return

  // Better Auth's own sign-up endpoint is global and ignores the per-site
  // `auth.allow_public_registration` setting. Nothing in the app calls it: public
  // registration goes through api/public/auth/register.post.ts (which enforces that
  // setting), and invites/restores create accounts in-process through Better Auth's
  // internal adapter (user-provisioning.ts), which never passes through this middleware. Leaving it open
  // let anyone pre-register an email address before its real owner was invited — the
  // invite would then attach its role to the attacker-controlled account.
  //
  // Same for sending verification emails: registration calls it in-process, nothing calls
  // it over HTTP, and it needs no sign-in. Left open, anyone could send unlimited email to
  // any unverified account, spending the Cloudflare quota every tenant shares.
  if (pathname === '/api/auth/sign-up/email' || pathname === '/api/auth/send-verification-email') {
    throw notFound()
  }

  const limitOpts = AUTH_RATE_LIMITS[pathname]
  if (limitOpts) {
    await rateLimit(event, { ...limitOpts, keyPrefix: `auth:${pathname}` })
  }

  const auth = await getOrCreateBetterAuth(event)

  // A "confirm your email" link only works for someone signed in as the account it belongs
  // to — otherwise anyone who opened one would confirm (and be signed in to) an account
  // somebody else registered with their address. See verify-email-gate.ts.
  if (pathname === '/api/auth/verify-email') {
    const url = getRequestURL(event)
    const claims = readVerifyTokenClaims(url.searchParams.get('token') ?? '')
    let session: { id: string; email: string } | null = null
    if (claims) {
      const headers = new Headers()
      for (const [name, value] of Object.entries(getRequestHeaders(event))) {
        if (value !== undefined) headers.set(name, value)
      }
      const current = await auth.api.getSession({ headers }).catch(() => null)
      session = current ? { id: current.user.id, email: current.user.email } : null
    }
    const decision = verifyEmailDecision(claims, session)
    if (decision !== 'allow') {
      return sendRedirect(event, verifySignInUrl(url.pathname + url.search, decision, url.searchParams.get('callbackURL') ?? undefined), 302)
    }
  }

  // Security-alert paths: capture who is acting *before* the handler runs —
  // change-password with revokeOtherSessions replaces the very session the request
  // arrived with, so asking afterwards would find nobody.
  let alertUserId: string | null = null
  // (reset-password is alerted from onPasswordReset instead — its user usually isn't signed in.)
  if (AUTH_PATH_ALERTS[pathname] && pathname !== '/api/auth/reset-password') {
    try {
      // Headers only — building a second Request via toWebRequest() here would share the
      // body stream the real handler call below still needs.
      const headers = new Headers()
      for (const [name, value] of Object.entries(getRequestHeaders(event))) {
        if (value !== undefined) headers.set(name, value)
      }
      const session = await auth.api.getSession({ headers })
      // verify-totp is shared between 2FA login (no session yet) and turning 2FA on from
      // /account (session exists and twoFactorEnabled is still false). Only alert on enable.
      if (pathname === '/api/auth/two-factor/verify-totp') {
        alertUserId = session && !(session.user as { twoFactorEnabled?: boolean }).twoFactorEnabled
          ? session.user.id
          : null
      }
      else {
        alertUserId = session?.user.id ?? null
      }
    }
    catch {
      alertUserId = null
    }
  }

  // Run inside the request context so Better Auth's own hooks (session.create.after,
  // onPasswordReset) can reach this live event — see auth-request-context.ts.
  const response = await authRequestContext.run({ event }, () => auth.handler(toWebRequest(event)))

  if (alertUserId && response.ok) {
    waitUntil(event, alertForAuthPath(event, alertUserId, pathname)
      .catch(err => console.error('[auth] Security alert failed:', err)))
  }
  return response
})
