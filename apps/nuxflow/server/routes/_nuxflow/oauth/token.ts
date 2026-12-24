import { defineEventHandler, getMethod, readBody, setResponseHeaders, setResponseStatus } from 'h3'
import { useDb } from '../../../utils/db'
import { rateLimit } from '../../../utils/rate-limit'
import { handleOAuthTokenRequest, OAuthTokenError } from '../../../utils/oauth/tokens'

// The token endpoint (RFC 6749 §3.2): code → tokens, refresh → new tokens. Public clients
// only (PKCE, no secret), called from apps and from browsers, so CORS is open and every
// answer is JSON the spec's way, not h3's error shape.
export default defineEventHandler(async (event) => {
  setResponseHeaders(event, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Cache-Control': 'no-store',
    'Pragma': 'no-cache',
  })
  const method = getMethod(event)
  if (method === 'OPTIONS') {
    setResponseStatus(event, 204)
    return ''
  }
  const fail = (err: OAuthTokenError) => {
    setResponseStatus(event, err.status)
    return { error: err.error, error_description: err.description }
  }
  if (method !== 'POST') return fail(new OAuthTokenError('invalid_request', 'Use POST.', 405))
  const siteId = event.context.siteId
  if (!siteId || event.context.isAccountsHost) return fail(new OAuthTokenError('invalid_request', 'Unknown site.', 404))
  await rateLimit(event, { limit: 30, windowMs: 60_000, keyPrefix: 'oauth-token', perVisitor: true })

  let raw: unknown
  try {
    raw = await readBody(event)
  } catch {
    return fail(new OAuthTokenError('invalid_request', 'The body must be form-encoded or JSON.'))
  }
  const body: Record<string, string> = {}
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') body[k] = v.slice(0, 2000)
  }
  try {
    return await handleOAuthTokenRequest(event, useDb(event), siteId, body)
  } catch (err) {
    if (err instanceof OAuthTokenError) return fail(err)
    throw err
  }
})
