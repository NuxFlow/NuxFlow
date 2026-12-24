// The rules for AI apps connecting to a site with OAuth (MCP authorization, spec version
// 2026-07-28; plan MYSTUFF/plan/26-mcp-oauth.md). Import-free: used by the server
// (server/utils/oauth/) and the Allow page.

/** What an app may be allowed to do: the scopes the MCP tools check. */
export const OAUTH_SCOPES = ['read:content', 'write:content', 'read:personal', 'manage:settings'] as const
export type OAuthScope = typeof OAUTH_SCOPES[number]

/** Asked for when an app doesn't say. */
export const DEFAULT_OAUTH_SCOPES: readonly OAuthScope[] = ['read:content', 'write:content']

export const OAUTH_SCOPE_LABELS: Record<OAuthScope, string> = {
  'read:content': 'Read your pages, posts, media, menus and settings',
  'write:content': 'Make and change pages, posts, media and menus (changes to live pages wait for you to publish)',
  'read:personal': 'Read people\'s details: form answers, bookings, orders and inbox messages',
  'manage:settings': 'Change the site\'s look and a few safe settings',
}

/** The MCP endpoint, the only place these tokens work. */
export const MCP_RESOURCE_PATH = '/api/v1/mcp'

export const ACCESS_TOKEN_TTL_SECONDS = 3600
export const REFRESH_TOKEN_TTL_DAYS = 30
export const AUTHORIZATION_CODE_TTL_SECONDS = 60
export const AUTHORIZATION_REQUEST_TTL_SECONDS = 600

/** The scopes asked for, in a space-separated `scope` parameter; unknown ones are left out. */
export function parseOAuthScopes(value: unknown): OAuthScope[] {
  if (typeof value !== 'string' || !value.trim()) return [...DEFAULT_OAUTH_SCOPES]
  const asked = new Set(value.trim().split(/\s+/))
  return OAUTH_SCOPES.filter(s => asked.has(s))
}

/** The resource identifier of a site's MCP server (RFC 8707): no trailing slash, no query. */
export function mcpResourceUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}${MCP_RESOURCE_PATH}`
}

/** True when `given` names this site's MCP server (a trailing slash is allowed). */
export function isThisResource(given: string, origin: string): boolean {
  return given.replace(/\/+$/, '') === mcpResourceUrl(origin)
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

function isLoopback(url: URL): boolean {
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)
}

/**
 * A client id an app may use: a Client ID Metadata Document URL. It must be https with a
 * path, and no fragment or credentials.
 */
export function isClientIdUrl(value: string): boolean {
  const url = parseUrl(value)
  return !!url && url.protocol === 'https:' && url.pathname.length > 1 && !url.hash && !url.username && !url.password && value.length <= 500
}

/** A redirect address an app may list: https, or plain http to this computer (desktop apps). */
export function isAllowedRedirectUri(value: string): boolean {
  const url = parseUrl(value)
  if (!url || url.hash || url.username || url.password) return false
  return url.protocol === 'https:' || isLoopback(url)
}

/**
 * Whether the redirect an app asked for is one its metadata lists. Exact match, except
 * that a loopback address may use any port (RFC 8252 §7.3: desktop apps pick a free one).
 */
export function redirectUriListed(requested: string, listed: readonly string[]): boolean {
  if (listed.includes(requested)) return true
  const req = parseUrl(requested)
  if (!req || !isLoopback(req)) return false
  return listed.some((l) => {
    const u = parseUrl(l)
    return !!u && isLoopback(u) && u.hostname === req.hostname && u.pathname === req.pathname && u.search === req.search
  })
}

export interface ClientMetadata {
  clientId: string
  clientName: string
  /** Where the metadata lives: the app's real web address, shown on the Allow page. */
  clientHost: string
  redirectUris: string[]
}

/** Checks a fetched Client ID Metadata Document against the URL it came from. */
export function checkClientMetadata(doc: unknown, clientIdUrl: string): ClientMetadata | { problem: string } {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { problem: 'The app\'s details aren\'t a JSON object.' }
  const d = doc as Record<string, unknown>
  if (d.client_id !== clientIdUrl) return { problem: 'The app\'s details are for a different client id.' }
  const name = typeof d.client_name === 'string' ? d.client_name.trim().slice(0, 100) : ''
  if (!name) return { problem: 'The app\'s details have no name.' }
  const uris = Array.isArray(d.redirect_uris) ? d.redirect_uris.filter((u): u is string => typeof u === 'string' && isAllowedRedirectUri(u)) : []
  if (!uris.length) return { problem: 'The app\'s details list no usable redirect address.' }
  // A public client: anything that needs a secret or key at the token endpoint isn't supported.
  const auth = d.token_endpoint_auth_method
  if (auth !== undefined && auth !== 'none') return { problem: 'This app wants to sign its requests with a key, which this site doesn\'t support.' }
  return { clientId: clientIdUrl, clientName: name, clientHost: new URL(clientIdUrl).hostname, redirectUris: uris.slice(0, 20) }
}

/** The host a redirect sends the code to, for the Allow page's warning. */
export function redirectHost(redirectUri: string): string {
  return parseUrl(redirectUri)?.hostname ?? ''
}

/** True when the code would go somewhere other than the app's own domain (or this computer). */
export function redirectLooksForeign(redirectUri: string, clientHost: string): boolean {
  const url = parseUrl(redirectUri)
  if (!url) return true
  if (isLoopback(url)) return false
  const host = url.hostname
  return host !== clientHost && !host.endsWith(`.${clientHost}`) && !clientHost.endsWith(`.${host}`)
}

/** The app's redirect address with the answer added (code or error), keeping its own query. */
export function redirectWith(redirectUri: string, params: Record<string, string | null | undefined>): string {
  const url = new URL(redirectUri)
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v)
  return url.toString()
}

/** What the Allow page is shown (GET /_nuxflow/oauth/consent). */
export interface OAuthConsentInfo {
  site: { id: string; name: string; domain: string; origin: string; logoUrl: string | null; primaryColor: string | null; allowRegistration: boolean }
  user: { name: string; email: string; image: string | null }
  client: { name: string; host: string; redirectHost: string; redirectLooksForeign: boolean }
  /** Asked for by the app, in order. */
  scopes: OAuthScope[]
  /** Of those, what this person's role lets them allow. */
  allowedScopes: OAuthScope[]
  /** Why they can't allow it at all (not on the site's team, plan…), or null. */
  refusal: string | null
}

/** One connected app, as Settings → API keys lists it. */
export interface OAuthConnectionListing {
  id: string
  clientName: string
  clientHost: string
  scopes: string[]
  userName: string | null
  isMine: boolean
  createdAt: string
  lastUsedAt: string | null
}
