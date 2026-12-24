/**
 * Connecting an AI app by signing in (OAuth, plan MYSTUFF/plan/26-mcp-oauth.md): the whole
 * flow in same-origin mode and under central sign-in, the token endpoint's refusals,
 * refresh rotation, revoking, and where the tokens work.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { auditLogs, oauthConnections, oauthRequests, oauthTokens, sessions, userSiteRoles } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'
import { bytesToBase64Url } from '../../shared/lib/base64'
import type * as AccountsOrigin from '../../server/utils/accounts-origin'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const CLIENT_ID = 'https://app.example/oauth/client.json'
const REDIRECT = 'https://app.example/callback'
vi.mock('../../server/utils/oauth/client-metadata', () => ({
  fetchClientMetadata: async (id: string) => id === CLIENT_ID
    ? { clientId: CLIENT_ID, clientName: 'Example AI', clientHost: 'app.example', redirectUris: [REDIRECT] }
    : { problem: 'Unknown app' },
  clearClientMetadataCache: () => {},
}))

const alerts: string[] = []
vi.mock('../../server/utils/security-alerts', () => ({
  alertInBackground: (_e: unknown, _u: string, type: string) => { alerts.push(type) },
}))

// Central sign-in, switched per test: the site's domain vs the accounts domain.
const mode = { central: false }
vi.mock('../../server/utils/accounts-origin', async (importOriginal) => {
  const real = await importOriginal<typeof AccountsOrigin>()
  return {
    ...real,
    isAccountsHost: (event: H3Event) => mode.central && !event.context.siteId,
    isTenantHostInCentralMode: (event: H3Event) => mode.central && !!event.context.siteId,
    accountsUrl: (path: string) => `https://accounts.example${path}`,
  }
})

vi.mock('../../server/utils/rate-limit', () => ({ rateLimit: async () => {} }))

const flow = await import('../../server/utils/oauth/flow')
const tokens = await import('../../server/utils/oauth/tokens')
const discovery = await import('../../server/utils/oauth/discovery')
const { default: apiKeyAuth } = await import('../../server/middleware/03.api-key-auth')
const { default: mcpRoute } = await import('../../server/api/v1/mcp')
const { default: discoveryMiddleware } = await import('../../server/middleware/04.oauth-discovery')

const SITE = 'site-oauth'
const OTHER = 'site-oauth-other'
const HOST = 'oauth.test'
let authorId: string
let viewerId: string

function siteEvent(opts: { path?: string; query?: Record<string, unknown>; cookies?: Record<string, string>; body?: unknown; method?: string; headers?: Record<string, string>; siteId?: string } = {}) {
  return createMockEvent({
    siteId: opts.siteId ?? SITE,
    path: opts.path ?? '/_nuxflow/oauth/authorize',
    query: opts.query,
    cookies: opts.cookies,
    body: opts.body,
    method: opts.method ?? 'GET',
    headers: { host: HOST, ...opts.headers },
  }) as unknown as H3Event & { _cookies: Record<string, string>; _status?: number; _responseHeaders: Record<string, string> }
}

async function pkce() {
  const verifier = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(40)))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return { verifier, challenge: bytesToBase64Url(new Uint8Array(digest)) }
}

function authorizeQuery(challenge: string, extra: Record<string, string> = {}) {
  return {
    response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT, state: 'st-1',
    code_challenge: challenge, code_challenge_method: 'S256', resource: `http://${HOST}/api/v1/mcp`,
    scope: 'read:content write:content', ...extra,
  }
}

/** Same-origin mode, start to finish: returns the code the app gets and the browser cookies. */
async function connect(scopes?: string[], extra: Record<string, string> = {}) {
  const { verifier, challenge } = await pkce()
  const start = siteEvent({ query: authorizeQuery(challenge, extra) })
  const step = await flow.startOAuthAuthorization(start, SITE, authorizeQuery(challenge, extra))
  if (!('redirect' in step)) throw new Error('expected a redirect')
  const requestId = new URL(step.redirect, 'http://x').searchParams.get('request')!
  const page = siteEvent({ path: '/_nuxflow/oauth/consent', cookies: start._cookies })
  const info = await flow.oauthConsentInfo(page, { requestId }, { id: authorId, name: 'Author', email: 'author@oauth.test' })
  const decided = await flow.decideOAuthConsent(page, { requestId, allow: true, scopes: scopes ?? info.allowedScopes }, { userId: authorId, sessionId: 'unused' })
  const back = new URL(decided.redirect)
  return { verifier, code: back.searchParams.get('code')!, back, info }
}

function tokenEvent(body: Record<string, string>, siteId = SITE) {
  return siteEvent({ path: '/_nuxflow/oauth/token', method: 'POST', body, siteId })
}

async function exchange(code: string, verifier: string, extra: Record<string, string> = {}) {
  return tokens.handleOAuthTokenRequest(tokenEvent({}), getCurrentTestDb(), SITE, {
    grant_type: 'authorization_code', code, code_verifier: verifier, client_id: CLIENT_ID, redirect_uri: REDIRECT,
    resource: `http://${HOST}/api/v1/mcp`, ...extra,
  })
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: HOST, locale: 'en' })
  await seedSite(db, { id: OTHER, domain: 'other-oauth.test', locale: 'en' })
  authorId = await seedUser(db, { name: 'Author', email: 'author@oauth.test' })
  viewerId = await seedUser(db, { name: 'Viewer', email: 'viewer@oauth.test' })
  await seedRole(db, authorId, SITE, 'author')
  await seedRole(db, viewerId, SITE, 'viewer')
})

afterAll(teardownTestDb)

beforeEach(() => {
  mode.central = false
  alerts.length = 0
})

describe('starting', () => {
  it('shows a page, never a redirect, for an unknown app or an unregistered redirect', async () => {
    const { challenge } = await pkce()
    const unknown = await flow.startOAuthAuthorization(siteEvent(), SITE, authorizeQuery(challenge, { client_id: 'https://evil.example/c.json' }))
    expect('page' in unknown).toBe(true)
    const wrongRedirect = await flow.startOAuthAuthorization(siteEvent(), SITE, authorizeQuery(challenge, { redirect_uri: 'https://evil.example/cb' }))
    expect('page' in wrongRedirect).toBe(true)
  })

  it('sends errors back to the app for a bad PKCE or resource', async () => {
    const noPkce = await flow.startOAuthAuthorization(siteEvent(), SITE, authorizeQuery('short', {}))
    expect('redirect' in noPkce && new URL(noPkce.redirect).searchParams.get('error')).toBe('invalid_request')
    const { challenge } = await pkce()
    const wrongResource = await flow.startOAuthAuthorization(siteEvent(), SITE, authorizeQuery(challenge, { resource: 'https://other.example/api/v1/mcp' }))
    expect('redirect' in wrongResource && new URL(wrongResource.redirect).searchParams.get('error')).toBe('invalid_target')
  })
})

describe('the Allow page', () => {
  it('refuses someone not on the team', async () => {
    const { challenge } = await pkce()
    const start = siteEvent()
    const step = await flow.startOAuthAuthorization(start, SITE, authorizeQuery(challenge))
    const requestId = new URL((step as { redirect: string }).redirect, 'http://x').searchParams.get('request')!
    const page = siteEvent({ cookies: start._cookies })
    const info = await flow.oauthConsentInfo(page, { requestId }, { id: viewerId, name: 'Viewer', email: 'viewer@oauth.test' })
    expect(info.refusal).toMatch(/team/)
    await expect(flow.decideOAuthConsent(page, { requestId, allow: true, scopes: ['read:content'] }, { userId: viewerId, sessionId: 'x' })).rejects.toMatchObject({ statusCode: 403 })
  })

  it('only offers what the role allows, and a person can untick', async () => {
    const { info, code, verifier } = await connect(['read:content'], { scope: 'read:content write:content read:personal manage:settings' })
    expect(info.scopes).toEqual(['read:content', 'write:content', 'read:personal', 'manage:settings'])
    // An author can't allow people's data or settings.
    expect(info.allowedScopes).toEqual(['read:content', 'write:content'])
    const pair = await exchange(code, verifier)
    expect(pair.scope).toBe('read:content')
  })

  it('needs the browser that started', async () => {
    const { challenge } = await pkce()
    const step = await flow.startOAuthAuthorization(siteEvent(), SITE, authorizeQuery(challenge))
    const requestId = new URL((step as { redirect: string }).redirect, 'http://x').searchParams.get('request')!
    const elsewhere = siteEvent({ cookies: {} })
    await expect(flow.decideOAuthConsent(elsewhere, { requestId, allow: true, scopes: ['read:content'] }, { userId: authorId, sessionId: 'x' })).rejects.toMatchObject({ statusCode: 403 })
  })

  it('deny sends access_denied back and forgets the request', async () => {
    const { challenge } = await pkce()
    const start = siteEvent()
    const step = await flow.startOAuthAuthorization(start, SITE, authorizeQuery(challenge))
    const requestId = new URL((step as { redirect: string }).redirect, 'http://x').searchParams.get('request')!
    const res = await flow.decideOAuthConsent(siteEvent({ cookies: start._cookies }), { requestId, allow: false, scopes: [] }, { userId: authorId, sessionId: 'x' })
    const back = new URL(res.redirect)
    expect(back.searchParams.get('error')).toBe('access_denied')
    expect(back.searchParams.get('state')).toBe('st-1')
    expect(await getCurrentTestDb().query.oauthRequests.findFirst({ where: eq(oauthRequests.id, requestId) })).toBeUndefined()
  })
})

describe('tokens', () => {
  it('swaps a code once, with the right verifier, and records the connection', async () => {
    const { code, verifier, back } = await connect()
    expect(back.origin + back.pathname).toBe(REDIRECT)
    expect(back.searchParams.get('state')).toBe('st-1')
    expect(back.searchParams.get('iss')).toBe(`http://${HOST}`)

    await expect(exchange(code, `${verifier}x`)).rejects.toMatchObject({ error: 'invalid_grant' })
    // The wrong verifier used the code up.
    await expect(exchange(code, verifier)).rejects.toMatchObject({ error: 'invalid_grant' })

    const second = await connect()
    const pair = await exchange(second.code, second.verifier)
    expect(pair.access_token).toMatch(/^nxo_at_/)
    expect(pair.refresh_token).toMatch(/^nxo_rt_/)
    expect(pair.scope).toBe('read:content write:content')
    expect(alerts).toContain('security.app_connected')
    const audit = await getCurrentTestDb().query.auditLogs.findFirst({ where: and(eq(auditLogs.siteId, SITE), eq(auditLogs.resource, 'oauth_connection')) })
    expect(audit).toBeTruthy()
    // One connection per person and app, however often it connects.
    const rows = await getCurrentTestDb().select().from(oauthConnections).where(eq(oauthConnections.siteId, SITE))
    expect(rows).toHaveLength(1)
  })

  it('refuses another app, redirect, resource or site', async () => {
    const a = await connect()
    await expect(exchange(a.code, a.verifier, { client_id: 'https://other.example/c.json' })).rejects.toMatchObject({ error: 'invalid_grant' })
    const b = await connect()
    await expect(exchange(b.code, b.verifier, { resource: 'https://other.example/api/v1/mcp' })).rejects.toMatchObject({ error: 'invalid_target' })
    const c = await connect()
    await expect(tokens.handleOAuthTokenRequest(tokenEvent({}, OTHER), getCurrentTestDb(), OTHER, {
      grant_type: 'authorization_code', code: c.code, code_verifier: c.verifier, client_id: CLIENT_ID, redirect_uri: REDIRECT,
    })).rejects.toMatchObject({ error: 'invalid_grant' })
  })

  it('rotates refresh tokens, and a reused one ends the connection', async () => {
    const { code, verifier } = await connect()
    const first = await exchange(code, verifier)
    const db = getCurrentTestDb()
    const refresh = (token: string) => tokens.handleOAuthTokenRequest(tokenEvent({}), db, SITE, { grant_type: 'refresh_token', refresh_token: token, client_id: CLIENT_ID })
    const second = await refresh(first.refresh_token)
    expect(second.access_token).not.toBe(first.access_token)
    expect(await tokens.findOAuthAccess(siteEvent(), db, SITE, second.access_token)).toBeTruthy()

    await expect(refresh(first.refresh_token)).rejects.toMatchObject({ error: 'invalid_grant' })
    // Copied token seen again: everything from that connection is gone.
    expect(await tokens.findOAuthAccess(siteEvent(), db, SITE, second.access_token)).toBeNull()
    await expect(refresh(second.refresh_token)).rejects.toMatchObject({ error: 'invalid_grant' })
  })

  it('revoking the refresh token disconnects the app', async () => {
    const { code, verifier } = await connect()
    const pair = await exchange(code, verifier)
    const db = getCurrentTestDb()
    await tokens.revokeOAuthToken(db, SITE, pair.refresh_token)
    expect(await tokens.findOAuthAccess(siteEvent(), db, SITE, pair.access_token)).toBeNull()
  })

  it('stops working when the person leaves the team', async () => {
    const tempId = await seedUser(getCurrentTestDb(), { name: 'Temp', email: 'temp@oauth.test' })
    await seedRole(getCurrentTestDb(), tempId, SITE, 'editor')
    const { challenge, verifier } = await pkce()
    const start = siteEvent()
    const step = await flow.startOAuthAuthorization(start, SITE, authorizeQuery(challenge))
    const requestId = new URL((step as { redirect: string }).redirect, 'http://x').searchParams.get('request')!
    const res = await flow.decideOAuthConsent(siteEvent({ cookies: start._cookies }), { requestId, allow: true, scopes: ['read:content'] }, { userId: tempId, sessionId: 'x' })
    const pair = await exchange(new URL(res.redirect).searchParams.get('code')!, verifier)

    await getCurrentTestDb().delete(userSiteRoles).where(and(eq(userSiteRoles.userId, tempId), eq(userSiteRoles.siteId, SITE)))
    const mcp = siteEvent({ path: '/api/v1/mcp', method: 'POST', headers: { authorization: `Bearer ${pair.access_token}` } })
    await apiKeyAuth(mcp)
    expect(mcp.context.apiKeyUserId).toBeUndefined()
    await expect(tokens.handleOAuthTokenRequest(tokenEvent({}), getCurrentTestDb(), SITE, { grant_type: 'refresh_token', refresh_token: pair.refresh_token, client_id: CLIENT_ID }))
      .rejects.toMatchObject({ error: 'invalid_grant' })
  })
})

describe('using the token', () => {
  it('works at the MCP endpoint only', async () => {
    const { code, verifier } = await connect()
    const pair = await exchange(code, verifier)
    const elsewhere = siteEvent({ path: '/api/v1/content', headers: { authorization: `Bearer ${pair.access_token}` } })
    await apiKeyAuth(elsewhere)
    expect(elsewhere.context.apiKeyUserId).toBeUndefined()

    const mcp = siteEvent({ path: '/api/v1/mcp', method: 'POST', headers: { authorization: `Bearer ${pair.access_token}` } })
    await apiKeyAuth(mcp)
    expect(mcp.context.apiKeyUserId).toBe(authorId)
    expect(mcp.context.authVia).toBe('oauth')
    expect(mcp.context.apiKeyScopes).toEqual(['read:content', 'write:content'])
  })

  it('a 401 says where to sign in', async () => {
    const event = siteEvent({ path: '/api/v1/mcp', method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'ping' } })
    await expect(mcpRoute(event)).rejects.toMatchObject({ statusCode: 401 })
    expect(event._responseHeaders['WWW-Authenticate'] ?? event._responseHeaders['www-authenticate'])
      .toContain(`resource_metadata="http://${HOST}/.well-known/oauth-protected-resource/api/v1/mcp"`)
  })

  it('a tool needing more than was allowed is a 403 insufficient_scope', async () => {
    const { code, verifier } = await connect(['read:content'])
    const pair = await exchange(code, verifier)
    const event = siteEvent({
      path: '/api/v1/mcp', method: 'POST', headers: { authorization: `Bearer ${pair.access_token}` },
      body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'create_content', arguments: {} } },
    })
    await apiKeyAuth(event)
    await mcpRoute(event)
    expect(event._status).toBe(403)
    const header = String(event._responseHeaders['WWW-Authenticate'] ?? event._responseHeaders['www-authenticate'])
    expect(header).toContain('error="insufficient_scope"')
    expect(header).toContain('scope="read:content write:content"')
  })
})

describe('central sign-in', () => {
  it('allows on the accounts domain and finishes on the site', async () => {
    mode.central = true
    const db = getCurrentTestDb()
    await db.insert(sessions).values({ id: 'sess-oauth', token: 'tok-oauth', userId: authorId, expiresAt: new Date(Date.now() + 86_400_000).toISOString() })
    const { challenge } = await pkce()
    const start = siteEvent()
    const step = await flow.startOAuthAuthorization(start, SITE, authorizeQuery(challenge))
    expect('redirect' in step && step.redirect).toMatch(/^https:\/\/accounts\.example\/authorize-app\?request=.+&site=site-oauth$/)
    const requestId = new URL((step as { redirect: string }).redirect).searchParams.get('request')!

    // The accounts domain has no site, and none of the site's cookies.
    const accounts = createMockEvent({ siteId: undefined as unknown as string, headers: { host: 'accounts.example' } }) as unknown as H3Event
    accounts.context.siteId = undefined
    const decided = await flow.decideOAuthConsent(accounts, { requestId, site: SITE, allow: true, scopes: ['read:content'] }, { userId: authorId, sessionId: 'sess-oauth' })
    const callback = new URL(decided.redirect)
    expect(callback.origin).toBe(`https://${HOST}`)
    expect(callback.pathname).toBe('/_nuxflow/oauth/callback')

    // A different browser can't finish it.
    const stranger = await flow.finishOAuthCallback(siteEvent({ cookies: {} }), SITE, Object.fromEntries(callback.searchParams))
    expect('page' in stranger).toBe(true)
  })

  it('the starting browser gets the app its code', async () => {
    mode.central = true
    const { challenge, verifier } = await pkce()
    const start = siteEvent()
    const step = await flow.startOAuthAuthorization(start, SITE, authorizeQuery(challenge))
    const requestId = new URL((step as { redirect: string }).redirect).searchParams.get('request')!
    const accounts = createMockEvent({ headers: { host: 'accounts.example' } }) as unknown as H3Event
    accounts.context.siteId = undefined
    const decided = await flow.decideOAuthConsent(accounts, { requestId, site: SITE, allow: true, scopes: ['read:content'] }, { userId: authorId, sessionId: 'sess-oauth' })
    const params = Object.fromEntries(new URL(decided.redirect).searchParams)
    const done = await flow.finishOAuthCallback(siteEvent({ cookies: start._cookies }), SITE, params)
    expect('redirect' in done).toBe(true)
    const code = new URL((done as { redirect: string }).redirect).searchParams.get('code')!
    const pair = await exchange(code, verifier)
    expect(pair.scope).toBe('read:content')
    // The one-time handoff code is used up.
    const again = await flow.finishOAuthCallback(siteEvent({ cookies: start._cookies }), SITE, params)
    expect('page' in again).toBe(true)
  })
})

describe('discovery', () => {
  it('serves both documents for the site', async () => {
    const prm = await discoveryMiddleware(siteEvent({ path: '/.well-known/oauth-protected-resource/api/v1/mcp' })) as Record<string, unknown>
    expect(prm.resource).toBe(`http://${HOST}/api/v1/mcp`)
    expect(prm.authorization_servers).toEqual([`http://${HOST}`])
    const as = await discoveryMiddleware(siteEvent({ path: '/.well-known/oauth-authorization-server' })) as Record<string, unknown>
    expect(as).toEqual(discovery.authorizationServerMetadata(`http://${HOST}`))
    expect(as.client_id_metadata_document_supported).toBe(true)
    expect(await discoveryMiddleware(siteEvent({ path: '/.well-known/other' }))).toBeUndefined()
  })
})

describe('Connected apps', () => {
  it('lists and disconnects', async () => {
    const db = getCurrentTestDb()
    const mine = await tokens.listOAuthConnections(db, SITE, { userId: authorId, all: false })
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.every(c => c.isMine)).toBe(true)
    // Someone else (not an admin) can't disconnect it.
    expect(await tokens.disconnectOAuthConnection(db, SITE, mine[0]!.id, { userId: viewerId, all: false })).toBeNull()
    expect(await tokens.disconnectOAuthConnection(db, SITE, mine[0]!.id, { userId: authorId, all: false })).toBeTruthy()
    const left = await db.select().from(oauthTokens).where(eq(oauthTokens.connectionId, mine[0]!.id))
    expect(left).toHaveLength(0)
  })
})
