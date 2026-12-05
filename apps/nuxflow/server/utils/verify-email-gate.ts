// Who may use an emailed "confirm your email" link (Better Auth's GET /api/auth/verify-email,
// gated in 04.auth-override.ts).
//
// Better Auth confirms the address for whoever opens the link, signed in or not, and then
// signs them in to the account. Self-registration proves nothing about the mailbox, so
// someone could register an account with another person's address and wait: if that
// person opened the "confirm your email" mail, the account — whose password the first
// person knows — counted as verified, and so as claimed (isUnclaimedAccount()), and an
// invitation to that address would hand its role straight to it. The email-change link has
// the same shape: move your own verified account to someone else's address and wait for
// them to confirm it.
//
// So a link only works for someone signed in as the account it belongs to: proof of the
// password (or a passkey) *and* the mailbox. The real owner of a new account just signs in
// first; someone who never made the account can't, and nothing changes. They can take the
// address over with "Forgot password" instead, which revokes the other sessions and, on an
// unverified account, removes passkeys and two-step sign-in (onPasswordReset).
import { base64ToBytes } from '../../shared/lib/base64'

export interface VerifyTokenClaims {
  /** The account's current address (for an email change, the address being changed from). */
  email: string
  /** Set on email-change tokens (and some plain ones): the account the link belongs to. */
  userId?: string
}

/**
 * Reads the claims from a verification token without checking its signature: only used
 * to decide whether to let the request through. Better Auth checks the signature itself,
 * so a forged token gets no further than it would have anyway. Null when unreadable.
 */
export function readVerifyTokenClaims(token: string): VerifyTokenClaims | null {
  const part = token.split('.')[1]
  if (!part) return null
  try {
    const json = JSON.parse(new TextDecoder().decode(base64ToBytes(part)))
    if (typeof json?.email !== 'string') return null
    return { email: json.email, userId: typeof json.userId === 'string' ? json.userId : undefined }
  }
  catch {
    return null
  }
}

export type VerifyEmailDecision = 'allow' | 'sign-in' | 'other-account'

/** Whether the signed-in person (if any) may use a link with these claims. */
export function verifyEmailDecision(
  claims: VerifyTokenClaims | null,
  session: { id: string; email: string } | null,
): VerifyEmailDecision {
  // An unreadable token: Better Auth refuses it with its own error.
  if (!claims) return 'allow'
  if (!session) return 'sign-in'
  const mine = claims.userId
    ? claims.userId === session.id
    : claims.email.toLowerCase() === session.email.toLowerCase()
  return mine ? 'allow' : 'other-account'
}

/**
 * The sign-in page to send someone to, coming back to the same link afterwards. Both
 * `next` (accounts origin) and `redirect` (single-site install) are set — each page reads
 * its own. `site` is carried from the link's callback, for the page's branding.
 */
export function verifySignInUrl(linkPath: string, decision: 'sign-in' | 'other-account', callbackURL: string | undefined): string {
  const params = new URLSearchParams({ next: linkPath, redirect: linkPath, confirmEmail: decision === 'sign-in' ? '1' : 'other' })
  if (callbackURL) {
    try {
      const site = new URL(callbackURL, 'http://x').searchParams.get('site')
      if (site) params.set('site', site)
    }
    catch { /* no branding then */ }
  }
  return `/login?${params}`
}
