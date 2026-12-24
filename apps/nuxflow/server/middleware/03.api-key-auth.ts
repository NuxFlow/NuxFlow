import { defineEventHandler, getHeader, getRequestURL } from 'h3'
import { sha256Hex } from '../utils/buffer'
import { useDb } from '../utils/db'
import { waitUntil } from '../utils/cf-env'
import { apiKeys, userSiteRoles } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { roleAtLeast, type Role } from '../utils/permissions'
import { planIncludes } from '../utils/hosting-plans'
import { findOAuthAccess, OAUTH_ACCESS_PREFIX } from '../utils/oauth/tokens'
import { MCP_RESOURCE_PATH } from '../../shared/lib/oauth'

const LAST_USED_RESOLUTION_MS = 60 * 60_000

export default defineEventHandler(async (event) => {
  const authHeader = getHeader(event, 'authorization')
  if (!authHeader?.startsWith('Bearer ')) return

  // API key auth only applies once a site has been resolved
  const siteId = event.context.siteId
  if (!siteId) return
  if (!(await planIncludes(useDb(event), siteId, 'developer'))) return

  const rawKey = authHeader.slice(7)
  const db = useDb(event)

  // A token an AI app got by OAuth (plan MYSTUFF/plan/26-mcp-oauth.md) is only good at the
  // MCP endpoint: anywhere else it's as if no token was sent.
  if (rawKey.startsWith(OAUTH_ACCESS_PREFIX)) {
    if (getRequestURL(event).pathname.replace(/\/+$/, '') !== MCP_RESOURCE_PATH) return
    const access = await findOAuthAccess(event, db, siteId, rawKey)
    if (!access) return
    const row = await db.query.userSiteRoles.findFirst({
      where: and(eq(userSiteRoles.userId, access.userId), eq(userSiteRoles.siteId, siteId)),
    })
    if (!row || !roleAtLeast(row.role as Role, 'author')) return
    event.context.apiKeyUserId = access.userId
    event.context.apiKeyRole = row.role
    event.context.apiKeyScopes = access.scopes
    event.context.authVia = 'oauth'
    event.context.oauthConnectionId = access.connectionId
    return
  }

  const keyHash = await sha256Hex(rawKey)

  // Scope lookup to the current site so a key from Site A cannot authenticate on Site B
  const apiKey = await db.query.apiKeys.findFirst({
    where: and(eq(apiKeys.keyHash, keyHash), eq(apiKeys.siteId, siteId)),
  })

  if (!apiKey) return

  // Check expiry
  if (apiKey.expiresAt && new Date(apiKey.expiresAt) < new Date()) return

  // Update last used — in the background, off the request's critical path. Drizzle query
  // builders are lazy thenables that only execute once awaited/then()'d, so the previous
  // bare `void db.update(...)` never actually ran; Promise.resolve() adopts the thenable,
  // which is what triggers execution, and waitUntil keeps the Worker alive until it lands.
  // At most once per LAST_USED_RESOLUTION_MS: it's shown as "last used" in the admin, not
  // an audit trail, and a busy headless/MCP client otherwise paid a D1 write per call.
  if (!apiKey.lastUsedAt || Date.now() - new Date(apiKey.lastUsedAt).getTime() > LAST_USED_RESOLUTION_MS) {
    waitUntil(event, Promise.resolve(
      db.update(apiKeys).set({ lastUsedAt: new Date().toISOString() }).where(and(eq(apiKeys.id, apiKey.id), eq(apiKeys.siteId, siteId))),
    ).catch(err => console.error('[api-key-auth] Failed to record lastUsedAt:', err)))
  }

  // Resolve role for this site. Deleting a user's userSiteRoles row (removing them
  // from the site) does not cascade-delete their API keys — those live on until
  // explicitly revoked — so a missing row here means access was revoked after the
  // key was issued, not "give them a default role". Every consumer of these context
  // fields (content/index.get.ts, public pages preview, mcp.ts) treats apiKeyUserId's
  // mere presence as "this is an authenticated request", so leaving both unset makes
  // a revoked key behave exactly like an unrecognized one instead of a residual
  // 'viewer'.
  const roleRow = await db.query.userSiteRoles.findFirst({
    where: and(eq(userSiteRoles.userId, apiKey.userId), eq(userSiteRoles.siteId, siteId)),
  })
  // A key whose owner has been moved down to `member` or `viewer` (neither may hold or
  // manage API keys) is revoked the same way: keys act on behalf of author+ team roles.
  if (!roleRow || !roleAtLeast(roleRow.role as Role, 'author')) return

  event.context.apiKeyUserId = apiKey.userId
  event.context.apiKeyRole = roleRow.role
  event.context.apiKeyScopes = apiKey.scopes
})
