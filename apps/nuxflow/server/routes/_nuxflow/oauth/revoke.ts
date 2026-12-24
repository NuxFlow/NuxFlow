import { defineEventHandler, getMethod, readBody, setResponseHeaders, setResponseStatus } from 'h3'
import { useDb } from '../../../utils/db'
import { rateLimit } from '../../../utils/rate-limit'
import { revokeOAuthToken } from '../../../utils/oauth/tokens'

// Token revocation (RFC 7009): always 200, whether or not the token was known.
export default defineEventHandler(async (event) => {
  setResponseHeaders(event, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Cache-Control': 'no-store',
  })
  const method = getMethod(event)
  if (method === 'OPTIONS') {
    setResponseStatus(event, 204)
    return ''
  }
  if (method !== 'POST') {
    setResponseStatus(event, 405)
    return { error: 'invalid_request', error_description: 'Use POST.' }
  }
  const siteId = event.context.siteId
  if (!siteId || event.context.isAccountsHost) {
    setResponseStatus(event, 404)
    return { error: 'invalid_request', error_description: 'Unknown site.' }
  }
  await rateLimit(event, { limit: 30, windowMs: 60_000, keyPrefix: 'oauth-revoke', perVisitor: true })
  let raw: unknown
  try {
    raw = await readBody(event)
  } catch {
    raw = null
  }
  const token = raw && typeof raw === 'object' && typeof (raw as { token?: unknown }).token === 'string' ? (raw as { token: string }).token.slice(0, 200) : ''
  await revokeOAuthToken(useDb(event), siteId, token)
  return {}
})
