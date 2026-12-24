import { defineEventHandler, getMethod, getRequestURL, setResponseHeaders, setResponseStatus } from 'h3'
import { useDb } from '../utils/db'
import { planIncludes } from '../utils/hosting-plans'
import {
  AUTHORIZATION_SERVER_PATH, PROTECTED_RESOURCE_PATH,
  authorizationServerMetadata, oauthIssuer, protectedResourceMetadata,
} from '../utils/oauth/discovery'

// The documents an AI app reads to connect by signing in (plan MYSTUFF/plan/26-mcp-oauth.md).
// Middleware rather than routes because they live under /.well-known/. A site whose plan
// doesn't include developer tools serves none of them (a 404), so apps fall back to keys.

const PATHS = new Set([PROTECTED_RESOURCE_PATH, `${PROTECTED_RESOURCE_PATH}/api/v1/mcp`, AUTHORIZATION_SERVER_PATH])

export default defineEventHandler(async (event) => {
  const path = getRequestURL(event).pathname
  if (!PATHS.has(path)) return
  const siteId = event.context.siteId
  if (!siteId || event.context.isAccountsHost) return
  const method = getMethod(event)
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') return
  if (!(await planIncludes(useDb(event), siteId, 'developer'))) return

  setResponseHeaders(event, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, MCP-Protocol-Version',
    'Cache-Control': 'public, max-age=300',
  })
  if (method === 'OPTIONS') {
    setResponseStatus(event, 204)
    return ''
  }
  const issuer = oauthIssuer(event)
  return path === AUTHORIZATION_SERVER_PATH ? authorizationServerMetadata(issuer) : protectedResourceMetadata(issuer)
})
