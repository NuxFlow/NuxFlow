import type { H3Event } from 'h3'
import { getCookie, getRequestURL, setCookie, setResponseHeaders, setResponseStatus } from 'h3'
import { and, eq, gt, isNull, lt } from 'drizzle-orm'
import { ulid } from 'ulid'
import { oauthRequests } from '@nuxflow/db/schema'
import { useDb, type Db } from '../db'
import { sha256Hex } from '../buffer'
import { randomToken } from '../../../shared/lib/base64'
import {
  AUTHORIZATION_CODE_TTL_SECONDS, AUTHORIZATION_REQUEST_TTL_SECONDS, OAUTH_SCOPES,
  isThisResource, mcpResourceUrl, parseOAuthScopes, redirectHost, redirectLooksForeign, redirectUriListed, redirectWith,
  type OAuthConsentInfo, type OAuthScope,
} from '../../../shared/lib/oauth'
import { escapeHtml } from '../../../shared/lib/html-text'
import { fetchClientMetadata } from './client-metadata'
import { oauthIssuer } from './discovery'
import { planIncludes } from '../hosting-plans'
import { allowedApiKeyScopesForRole, isTeamRole, roleAtLeast, type Role } from '../permissions'
import { accountsUrl, isAccountsHost, isTenantHostInCentralMode } from '../accounts-origin'
import { findSiteForAccounts } from '../accounts-sites'
import { consumeSiteAuthCode, issueSiteAuthCode, siteOriginForDomain } from '../site-auth'
import { getSiteInfo } from '../site-info'
import { isMemberPool } from '../control-plane'
import { forbidden, httpError, notFound, validationError } from '../response'

// The browser half of an AI app connecting to a site (plan MYSTUFF/plan/26-mcp-oauth.md):
//
//  1. /_nuxflow/oauth/authorize on the site checks the app's request, stores it, binds this
//     browser with a cookie and sends it to the Allow page (/authorize-app).
//  2. The Allow page is on the accounts domain under central sign-in — never where the
//     site's own scripts run, or they could click Allow for whoever visits — and on the
//     site itself in same-origin mode. Allowing records who allowed what on the request.
//  3. Under central sign-in the accounts domain hands a one-time code back to the site
//     (the site sign-in handoff, site-auth.ts, with this request's own callback address),
//     and /_nuxflow/oauth/callback checks it and the browser cookie.
//  4. The site sends the app an authorization code, which the app swaps for tokens at
//     /_nuxflow/oauth/token (tokens.ts).

const CODE_CHALLENGE_RE = /^[\w.~-]{43,128}$/
const SITE_PLAN_REFUSAL = 'This site\'s plan doesn\'t include connecting apps.'

function secureRequest(event: H3Event): boolean {
  return getRequestURL(event).protocol === 'https:'
}

/** `__Host-` so a sibling subdomain's script can't plant it (as site-auth.ts's state cookie). */
function browserCookieName(event: H3Event): string {
  return secureRequest(event) ? '__Host-nuxflow_oauth' : 'nuxflow_oauth'
}

/** One value per browser, reused by every request started within its lifetime. */
function browserNonce(event: H3Event): string {
  const name = browserCookieName(event)
  const nonce = getCookie(event, name) || randomToken()
  setCookie(event, name, nonce, { httpOnly: true, secure: secureRequest(event), sameSite: 'lax', path: '/', maxAge: AUTHORIZATION_REQUEST_TTL_SECONDS })
  return nonce
}

async function sameBrowser(event: H3Event, nonceHash: string): Promise<boolean> {
  const nonce = getCookie(event, browserCookieName(event))
  return !!nonce && (await sha256Hex(nonce)) === nonceHash
}

/** A plain page for a request that can't be sent back to the app (unknown app or redirect). */
export function oauthErrorPage(event: H3Event, message: string): string {
  setResponseStatus(event, 400)
  setResponseHeaders(event, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' })
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Couldn't connect the app</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px;background:#f9fafb;color:#111827}main{max-width:440px;text-align:center}p{color:#4b5563;line-height:1.5}</style></head>
<body><main><h1>Couldn't connect the app</h1><p>${escapeHtml(message)}</p><p>Go back to the app and try again. If it keeps happening, the app may not support this site yet.</p></main></body></html>`
}

export type OAuthStep = { redirect: string } | { page: string }

// ── 1. The app's request ─────────────────────────────────────────────────────────────────

export async function startOAuthAuthorization(event: H3Event, siteId: string, query: Record<string, unknown>): Promise<OAuthStep> {
  const str = (k: string) => (typeof query[k] === 'string' ? query[k] as string : '')
  const clientId = str('client_id')
  const redirectUri = str('redirect_uri')
  const state = str('state').slice(0, 500) || null
  const issuer = oauthIssuer(event)

  // Until the app and its redirect address check out, nothing may be sent to that address.
  if (!clientId || !redirectUri) return { page: oauthErrorPage(event, 'The app didn\'t say who it is or where to send you back.') }
  const client = await fetchClientMetadata(clientId)
  if ('problem' in client) return { page: oauthErrorPage(event, client.problem) }
  if (!redirectUriListed(redirectUri, client.redirectUris)) {
    return { page: oauthErrorPage(event, `The address ${client.clientName} wants to send you back to isn't one it has registered.`) }
  }
  const fail = (error: string, description: string): OAuthStep => ({ redirect: redirectWith(redirectUri, { error, error_description: description, state, iss: issuer }) })

  if (str('response_type') !== 'code') return fail('unsupported_response_type', 'Only response_type=code is supported.')
  if (str('code_challenge_method') !== 'S256' || !CODE_CHALLENGE_RE.test(str('code_challenge'))) {
    return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required.')
  }
  const resource = str('resource')
  if (resource && !isThisResource(resource, issuer)) return fail('invalid_target', `The resource must be ${mcpResourceUrl(issuer)}.`)
  const scopes = parseOAuthScopes(query.scope)
  if (!scopes.length) return fail('invalid_scope', `Ask for one or more of: ${OAUTH_SCOPES.join(' ')}.`)

  const db = useDb(event)
  if (!(await planIncludes(db, siteId, 'developer'))) return fail('access_denied', SITE_PLAN_REFUSAL)

  // Old requests go when new ones come (the prune task sweeps the rest).
  await db.delete(oauthRequests).where(and(eq(oauthRequests.siteId, siteId), lt(oauthRequests.expiresAt, new Date().toISOString())))
  const id = `${ulid()}${randomToken(12)}`
  await db.insert(oauthRequests).values({
    id,
    siteId,
    issuer,
    clientId,
    clientName: client.clientName,
    clientHost: client.clientHost,
    redirectUri,
    state,
    codeChallenge: str('code_challenge'),
    scopes,
    nonceHash: await sha256Hex(browserNonce(event)),
    expiresAt: new Date(Date.now() + AUTHORIZATION_REQUEST_TTL_SECONDS * 1000).toISOString(),
  })

  const params = new URLSearchParams({ request: id })
  if (isTenantHostInCentralMode(event)) {
    params.set('site', siteId)
    return { redirect: accountsUrl(`/authorize-app?${params}`) }
  }
  return { redirect: `/authorize-app?${params}` }
}

// ── 2. The Allow page ────────────────────────────────────────────────────────────────────

interface ConsentContext {
  siteId: string
  site: OAuthConsentInfo['site']
  domain: string
  role: Role | null
  poolId: string | null
  central: boolean
}

/** Which site the Allow page is for, and the signed-in person's role there. */
async function consentContext(event: H3Event, siteParam: string | undefined, userId: string): Promise<ConsentContext> {
  const central = isAccountsHost(event)
  let siteId: string
  if (central) {
    if (!siteParam) throw validationError('Which site is this for?')
    siteId = siteParam
  } else {
    // A site's own domain only serves the Allow page when there's no accounts domain.
    if (isTenantHostInCentralMode(event) || !event.context.siteId) throw notFound()
    siteId = event.context.siteId
  }
  const found = await findSiteForAccounts(event, siteId, userId)
  if (!found) throw notFound('This site isn\'t available')
  return {
    siteId,
    site: { id: found.site.id, name: found.site.name, domain: found.site.domain, origin: found.site.origin, logoUrl: found.site.logoUrl, primaryColor: found.site.primaryColor, allowRegistration: found.site.allowRegistration },
    domain: found.site.domain,
    role: (found.role as Role | null) ?? null,
    poolId: found.poolId,
    central,
  }
}

async function pendingRequest(db: Db, siteId: string, requestId: string) {
  return db.query.oauthRequests.findFirst({
    where: and(eq(oauthRequests.id, requestId), eq(oauthRequests.siteId, siteId), isNull(oauthRequests.approvedBy), gt(oauthRequests.expiresAt, new Date().toISOString())),
  })
}

function refusalFor(ctx: ConsentContext, hasPlan: boolean): string | null {
  if (ctx.poolId) return 'Connecting apps to this site isn\'t available yet.'
  if (!ctx.role || !isTeamRole(ctx.role) || !roleAtLeast(ctx.role, 'author')) {
    return `Only ${ctx.site.name}'s team (authors and above) can connect apps to it. You aren't on its team with this account.`
  }
  if (!hasPlan) return SITE_PLAN_REFUSAL
  return null
}

export async function oauthConsentInfo(
  event: H3Event,
  input: { requestId: string; site?: string },
  user: { id: string; name: string; email: string; image?: string | null },
): Promise<OAuthConsentInfo> {
  const ctx = await consentContext(event, input.site, user.id)
  const db = useDb(event)
  const request = ctx.poolId ? null : await pendingRequest(db, ctx.siteId, input.requestId)
  if (!request && !ctx.poolId) throw notFound('This request has expired or was already answered. Start again from the app.')
  const scopes = (request?.scopes ?? []) as OAuthScope[]
  const allowed = new Set<string>(ctx.role ? allowedApiKeyScopesForRole(ctx.role) : [])
  return {
    site: ctx.site,
    user: { name: user.name, email: user.email, image: user.image ?? null },
    client: {
      name: request?.clientName ?? '',
      host: request?.clientHost ?? '',
      redirectHost: request ? redirectHost(request.redirectUri) : '',
      redirectLooksForeign: request ? redirectLooksForeign(request.redirectUri, request.clientHost) : false,
    },
    scopes,
    allowedScopes: scopes.filter(s => allowed.has(s)),
    refusal: refusalFor(ctx, ctx.poolId ? false : await planIncludes(db, ctx.siteId, 'developer')),
  }
}

/** Allow (with the scopes ticked) or Deny. Returns where to send the browser. */
export async function decideOAuthConsent(
  event: H3Event,
  input: { requestId: string; site?: string; allow: boolean; scopes: string[] },
  session: { userId: string; sessionId: string },
): Promise<{ redirect: string }> {
  const ctx = await consentContext(event, input.site, session.userId)
  const db = useDb(event)
  const request = ctx.poolId ? null : await pendingRequest(db, ctx.siteId, input.requestId)
  if (!request) throw notFound('This request has expired or was already answered. Start again from the app.')

  if (!input.allow) {
    await db.delete(oauthRequests).where(and(eq(oauthRequests.id, request.id), eq(oauthRequests.siteId, ctx.siteId)))
    return { redirect: redirectWith(request.redirectUri, { error: 'access_denied', error_description: 'The person declined.', state: request.state, iss: request.issuer }) }
  }

  const refusal = refusalFor(ctx, await planIncludes(db, ctx.siteId, 'developer'))
  if (refusal) throw forbidden(refusal)
  const allowed = new Set<string>(allowedApiKeyScopesForRole(ctx.role!))
  const chosen = (request.scopes as string[]).filter(s => input.scopes.includes(s) && allowed.has(s))
  if (!chosen.length) throw validationError('Tick at least one thing the app may do.')

  const [approved] = await db.update(oauthRequests)
    .set({ approvedBy: session.userId, approvedScopes: chosen })
    .where(and(eq(oauthRequests.id, request.id), eq(oauthRequests.siteId, ctx.siteId), isNull(oauthRequests.approvedBy)))
    .returning()
  if (!approved) throw httpError({ status: 409, message: 'This request was already answered.' })

  if (ctx.central) {
    // Back to the site with a one-time code; its callback finishes in the browser that started.
    const callback = oauthCallbackUrl(ctx.domain, approved.id)
    const code = await issueSiteAuthCode(event, { userId: session.userId, siteId: ctx.siteId, parentSessionId: session.sessionId, redirectUri: callback })
    return { redirect: `${callback}&${new URLSearchParams({ code })}` }
  }
  if (!(await sameBrowser(event, approved.nonceHash))) {
    throw forbidden('Finish connecting in the browser you started in.')
  }
  return { redirect: await issueAuthorizationCode(db, approved) }
}

// ── 3. Back on the site (central sign-in) ────────────────────────────────────────────────

/** The site's callback for one request, from its stored domain: never from the request. */
export function oauthCallbackUrl(domain: string, requestId: string): string {
  return `${siteOriginForDomain(domain)}/_nuxflow/oauth/callback?${new URLSearchParams({ request: requestId })}`
}

export async function finishOAuthCallback(event: H3Event, siteId: string, query: Record<string, unknown>): Promise<OAuthStep> {
  const requestId = typeof query.request === 'string' ? query.request : ''
  const code = typeof query.code === 'string' ? query.code : ''
  if (!requestId || !code) return { page: oauthErrorPage(event, 'The link is incomplete.') }
  // Sites in member pools redeem through the control plane: plan 26, phase 2.
  if (isMemberPool()) return { page: oauthErrorPage(event, 'Connecting apps to this site isn\'t available yet.') }

  const db = useDb(event)
  const site = await getSiteInfo(event, siteId)
  if (!site) throw notFound()
  const grant = await consumeSiteAuthCode(db, code, siteId, oauthCallbackUrl(site.domain, requestId))
  if (!grant) return { page: oauthErrorPage(event, 'The link expired or was already used.') }

  const request = await db.query.oauthRequests.findFirst({
    where: and(eq(oauthRequests.id, requestId), eq(oauthRequests.siteId, siteId), eq(oauthRequests.approvedBy, grant.userId), gt(oauthRequests.expiresAt, new Date().toISOString())),
  })
  if (!request) return { page: oauthErrorPage(event, 'This request has expired. Start again from the app.') }
  if (!(await sameBrowser(event, request.nonceHash))) {
    return { page: oauthErrorPage(event, 'Finish connecting in the browser you started in (or allow cookies for this site).') }
  }
  return { redirect: await issueAuthorizationCode(db, request) }
}

// ── 4. The code for the app ──────────────────────────────────────────────────────────────

async function issueAuthorizationCode(db: Db, request: typeof oauthRequests.$inferSelect): Promise<string> {
  const code = randomToken()
  const [row] = await db.update(oauthRequests)
    .set({ codeHash: await sha256Hex(code), codeExpiresAt: new Date(Date.now() + AUTHORIZATION_CODE_TTL_SECONDS * 1000).toISOString() })
    .where(and(eq(oauthRequests.id, request.id), eq(oauthRequests.siteId, request.siteId), isNull(oauthRequests.codeHash)))
    .returning({ id: oauthRequests.id })
  if (!row) throw httpError({ status: 409, message: 'This request was already finished.' })
  return redirectWith(request.redirectUri, { code, state: request.state, iss: request.issuer })
}
