import type { H3Event } from 'h3'
import { and, desc, eq, gt, isNull } from 'drizzle-orm'
import { ulid } from 'ulid'
import { oauthConnections, oauthRequests, oauthTokens, users } from '@nuxflow/db/schema'
import type { Db } from '../db'
import { sha256Hex } from '../buffer'
import { randomToken, bytesToBase64Url } from '../../../shared/lib/base64'
import { ACCESS_TOKEN_TTL_SECONDS, REFRESH_TOKEN_TTL_DAYS, isThisResource, type OAuthConnectionListing } from '../../../shared/lib/oauth'
import { getUserSiteRole, isTeamRole, roleAtLeast, type Role } from '../permissions'
import { planIncludes } from '../hosting-plans'
import { writeAuditLog } from '../audit'
import { alertInBackground } from '../security-alerts'
import { waitUntil } from '../cf-env'

// The app half of a connection (plan MYSTUFF/plan/26-mcp-oauth.md): swapping the
// authorization code for tokens, refreshing them, revoking them, and looking an access
// token up for 03.api-key-auth.ts. Tokens are random, stored as SHA-256 hashes (as API
// keys), and only ever valid on the site that issued them, at its MCP endpoint.

export const OAUTH_ACCESS_PREFIX = 'nxo_at_'
const REFRESH_PREFIX = 'nxo_rt_'
const VERIFIER_RE = /^[\w.~-]{43,128}$/
const LAST_USED_RESOLUTION_MS = 60 * 60_000

/** An OAuth error answer (RFC 6749 §5.2), sent as JSON by the token route. */
export class OAuthTokenError extends Error {
  constructor(readonly error: string, readonly description: string, readonly status = 400) {
    super(description)
  }
}

export interface OAuthTokenResponse {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  refresh_token: string
  scope: string
}

function nowIso(): string {
  return new Date().toISOString()
}

async function pkceMatches(verifier: string, challenge: string): Promise<boolean> {
  if (!VERIFIER_RE.test(verifier)) return false
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return bytesToBase64Url(new Uint8Array(digest)) === challenge
}

/** The person may still use apps here: author+ on the team, and the plan includes it. */
async function stillAllowed(db: Db, siteId: string, userId: string): Promise<Role | null> {
  const row = await getUserSiteRole(db, userId, siteId)
  const role = (row?.role ?? null) as Role | null
  if (!role || !isTeamRole(role) || !roleAtLeast(role, 'author')) return null
  return (await planIncludes(db, siteId, 'developer')) ? role : null
}

async function issueTokenPair(db: Db, siteId: string, connectionId: string, scopes: string[]): Promise<OAuthTokenResponse> {
  const access = `${OAUTH_ACCESS_PREFIX}${randomToken()}`
  const refresh = `${REFRESH_PREFIX}${randomToken()}`
  await db.insert(oauthTokens).values([
    { tokenHash: await sha256Hex(access), siteId, connectionId, kind: 'access', expiresAt: new Date(Date.now() + ACCESS_TOKEN_TTL_SECONDS * 1000).toISOString() },
    { tokenHash: await sha256Hex(refresh), siteId, connectionId, kind: 'refresh', expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 86_400_000).toISOString() },
  ])
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TOKEN_TTL_SECONDS, refresh_token: refresh, scope: scopes.join(' ') }
}

async function deleteConnection(db: Db, siteId: string, connectionId: string): Promise<void> {
  await db.delete(oauthConnections).where(and(eq(oauthConnections.id, connectionId), eq(oauthConnections.siteId, siteId)))
}

/** POST /_nuxflow/oauth/token. Throws OAuthTokenError for anything refused. */
export async function handleOAuthTokenRequest(event: H3Event, db: Db, siteId: string, body: Record<string, string>): Promise<OAuthTokenResponse> {
  switch (body.grant_type) {
    case 'authorization_code': return exchangeAuthorizationCode(event, db, siteId, body)
    case 'refresh_token': return refreshOAuthTokens(db, siteId, body)
    default: throw new OAuthTokenError('unsupported_grant_type', 'Use authorization_code or refresh_token.')
  }
}

async function exchangeAuthorizationCode(event: H3Event, db: Db, siteId: string, body: Record<string, string>): Promise<OAuthTokenResponse> {
  const { code, code_verifier: verifier, client_id: clientId, redirect_uri: redirectUri, resource } = body
  if (!code || !verifier || !clientId || !redirectUri) throw new OAuthTokenError('invalid_request', 'code, code_verifier, client_id and redirect_uri are required.')

  // Single use: the request (and its code) is gone once read, whatever happens next.
  const [request] = await db.delete(oauthRequests)
    .where(and(eq(oauthRequests.codeHash, await sha256Hex(code)), eq(oauthRequests.siteId, siteId)))
    .returning()
  const invalid = new OAuthTokenError('invalid_grant', 'The code is unknown, expired, already used, or was issued for another app or redirect.')
  if (!request?.codeExpiresAt || !request.approvedBy || !request.approvedScopes?.length) throw invalid
  if (request.codeExpiresAt < nowIso() || request.clientId !== clientId || request.redirectUri !== redirectUri) throw invalid
  if (!(await pkceMatches(verifier, request.codeChallenge))) throw new OAuthTokenError('invalid_grant', 'The code_verifier doesn\'t match.')
  if (resource && !isThisResource(resource, request.issuer)) throw new OAuthTokenError('invalid_target', 'The resource isn\'t this site\'s MCP server.')

  const userId = request.approvedBy
  if (!(await stillAllowed(db, siteId, userId))) throw new OAuthTokenError('invalid_grant', 'This person can no longer connect apps to this site.')

  // One connection per person, app and site: allowing it again updates what it may do.
  const scopes = request.approvedScopes
  const existing = await db.query.oauthConnections.findFirst({
    where: and(eq(oauthConnections.siteId, siteId), eq(oauthConnections.userId, userId), eq(oauthConnections.clientId, clientId)),
  })
  let connectionId: string
  if (existing) {
    connectionId = existing.id
    await db.update(oauthConnections)
      .set({ scopes, clientName: request.clientName, clientHost: request.clientHost, updatedAt: nowIso() })
      .where(and(eq(oauthConnections.id, existing.id), eq(oauthConnections.siteId, siteId)))
  } else {
    connectionId = ulid()
    await db.insert(oauthConnections).values({ id: connectionId, siteId, userId, clientId, clientName: request.clientName, clientHost: request.clientHost, scopes })
  }
  const tokens = await issueTokenPair(db, siteId, connectionId, scopes)

  await writeAuditLog(event, userId, {
    action: existing ? 'update' : 'create',
    resource: 'oauth_connection',
    resourceId: connectionId,
    after: { app: request.clientName, appAddress: request.clientHost, scopes },
  })
  alertInBackground(event, userId, 'security.app_connected', `${request.clientName} was connected to your account`,
    `${request.clientName} (${request.clientHost}) can now work on this site as you, with: ${scopes.join(', ')}. If this wasn't you, disconnect it in Settings → API keys → Connected apps.`)
  return tokens
}

async function refreshOAuthTokens(db: Db, siteId: string, body: Record<string, string>): Promise<OAuthTokenResponse> {
  const { refresh_token: refreshToken, client_id: clientId } = body
  if (!refreshToken || !clientId) throw new OAuthTokenError('invalid_request', 'refresh_token and client_id are required.')
  const hash = await sha256Hex(refreshToken)
  const row = await db.query.oauthTokens.findFirst({
    where: and(eq(oauthTokens.tokenHash, hash), eq(oauthTokens.siteId, siteId), eq(oauthTokens.kind, 'refresh')),
  })
  const invalid = new OAuthTokenError('invalid_grant', 'The refresh token is unknown, expired or was revoked. Connect the app again.')
  if (!row) throw invalid
  const connection = await db.query.oauthConnections.findFirst({ where: and(eq(oauthConnections.id, row.connectionId), eq(oauthConnections.siteId, siteId)) })
  if (!connection || connection.clientId !== clientId) throw invalid

  // Rotation: each refresh token works once. Seeing a used one again means it was copied,
  // so the whole connection goes (RFC 9700 §4.14.2).
  const [claimed] = row.usedAt
    ? []
    : await db.update(oauthTokens).set({ usedAt: nowIso() })
        .where(and(eq(oauthTokens.tokenHash, hash), eq(oauthTokens.siteId, siteId), isNull(oauthTokens.usedAt)))
        .returning({ hash: oauthTokens.tokenHash })
  if (!claimed) {
    await deleteConnection(db, siteId, connection.id)
    throw invalid
  }
  if (row.expiresAt < nowIso()) throw invalid
  if (!(await stillAllowed(db, siteId, connection.userId))) throw new OAuthTokenError('invalid_grant', 'This person can no longer use apps on this site.')
  return issueTokenPair(db, siteId, connection.id, connection.scopes)
}

/** POST /_nuxflow/oauth/revoke (RFC 7009): a refresh token ends the connection. */
export async function revokeOAuthToken(db: Db, siteId: string, token: string): Promise<void> {
  if (!token) return
  const hash = await sha256Hex(token)
  const row = await db.query.oauthTokens.findFirst({ where: and(eq(oauthTokens.tokenHash, hash), eq(oauthTokens.siteId, siteId)) })
  if (!row) return
  if (row.kind === 'refresh') await deleteConnection(db, siteId, row.connectionId)
  else await db.delete(oauthTokens).where(and(eq(oauthTokens.tokenHash, hash), eq(oauthTokens.siteId, siteId)))
}

export interface OAuthAccess { userId: string; scopes: string[]; connectionId: string; clientName: string }

/** A live access token for this site, or null. */
export async function findOAuthAccess(event: H3Event, db: Db, siteId: string, token: string): Promise<OAuthAccess | null> {
  const [row] = await db.select({
    connectionId: oauthConnections.id,
    userId: oauthConnections.userId,
    scopes: oauthConnections.scopes,
    clientName: oauthConnections.clientName,
    lastUsedAt: oauthConnections.lastUsedAt,
  })
    .from(oauthTokens)
    .innerJoin(oauthConnections, eq(oauthConnections.id, oauthTokens.connectionId))
    .where(and(
      eq(oauthTokens.tokenHash, await sha256Hex(token)),
      eq(oauthTokens.siteId, siteId),
      eq(oauthTokens.kind, 'access'),
      gt(oauthTokens.expiresAt, nowIso()),
    ))
    .limit(1)
  if (!row) return null
  if (!row.lastUsedAt || Date.now() - new Date(row.lastUsedAt).getTime() > LAST_USED_RESOLUTION_MS) {
    waitUntil(event, Promise.resolve(
      db.update(oauthConnections).set({ lastUsedAt: nowIso() }).where(and(eq(oauthConnections.id, row.connectionId), eq(oauthConnections.siteId, siteId))),
    ).catch(err => console.error('[oauth] Failed to record lastUsedAt:', err)))
  }
  return { userId: row.userId, scopes: row.scopes, connectionId: row.connectionId, clientName: row.clientName }
}

// ── Settings → API keys → Connected apps ────────────────────────────────────────────────

/** Admins see everyone's connections; anyone else their own. */
export async function listOAuthConnections(db: Db, siteId: string, viewer: { userId: string; all: boolean }): Promise<OAuthConnectionListing[]> {
  const rows = await db.select({
    id: oauthConnections.id,
    clientName: oauthConnections.clientName,
    clientHost: oauthConnections.clientHost,
    scopes: oauthConnections.scopes,
    userId: oauthConnections.userId,
    userName: users.name,
    createdAt: oauthConnections.createdAt,
    lastUsedAt: oauthConnections.lastUsedAt,
  })
    .from(oauthConnections)
    .leftJoin(users, eq(users.id, oauthConnections.userId))
    .where(viewer.all ? eq(oauthConnections.siteId, siteId) : and(eq(oauthConnections.siteId, siteId), eq(oauthConnections.userId, viewer.userId)))
    .orderBy(desc(oauthConnections.createdAt))
  return rows.map(({ userId, ...r }) => ({ ...r, isMine: userId === viewer.userId }))
}

/** Disconnects an app: its tokens go with it. Returns what was disconnected, or null. */
export async function disconnectOAuthConnection(db: Db, siteId: string, id: string, viewer: { userId: string; all: boolean }) {
  const [row] = await db.delete(oauthConnections)
    .where(viewer.all
      ? and(eq(oauthConnections.id, id), eq(oauthConnections.siteId, siteId))
      : and(eq(oauthConnections.id, id), eq(oauthConnections.siteId, siteId), eq(oauthConnections.userId, viewer.userId)))
    .returning({ id: oauthConnections.id, clientName: oauthConnections.clientName, userId: oauthConnections.userId })
  return row ?? null
}
