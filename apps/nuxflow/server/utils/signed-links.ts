import { useRuntimeConfig } from 'nitropack/runtime'
import { hmacSha256Hex, constantTimeEqualHex } from './webhook-crypto'
import { httpError } from './response'

// Signed links: an HMAC of a few `:`-joined parts (a purpose word, the site, a row id…)
// under the deployment secret, so nothing is stored and nobody can build a link for
// someone else's row. Purpose-bound by the first part: a confirm token can't cancel.
// The message is exactly `parts.join(':')` — every module used that shape before this
// existed, so links already sent by email keep working.

/**
 * The deployment's secret (`NUXT_BETTER_AUTH_SECRET`) for signing links and cookies. Throws
 * a clear 500 when it's unset, rather than Web Crypto's "HMAC key length (0)".
 */
export function deploymentSecret(): string {
  const value = useRuntimeConfig().betterAuthSecret as string | undefined
  if (!value) throw httpError({ status: 500, message: 'NUXT_BETTER_AUTH_SECRET is not set' })
  return value
}

/** The token for a link: hex HMAC-SHA256 of `parts.join(':')`. */
export function signLink(...parts: (string | number)[]): Promise<string> {
  return hmacSha256Hex(deploymentSecret(), parts.join(':'))
}

const TOKEN_RE = /^[0-9a-f]{64}$/

/** True when `token` is the token signLink() gives for the same parts (constant-time). */
export async function verifyLink(token: unknown, ...parts: (string | number)[]): Promise<boolean> {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return false
  return constantTimeEqualHex(await signLink(...parts), token)
}
