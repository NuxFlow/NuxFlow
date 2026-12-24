import type { H3Event } from 'h3'
import { getRequestURL } from 'h3'
import { MCP_RESOURCE_PATH, OAUTH_SCOPES, mcpResourceUrl } from '../../../shared/lib/oauth'

// What an AI app reads to find out how to connect (MCP authorization 2026-07-28): the
// Protected Resource Metadata of the MCP endpoint (RFC 9728) and this site's own
// Authorization Server Metadata (RFC 8414). Each site is its own issuer: the origin the
// app reached it on. Served by middleware/04.oauth-discovery.ts.

export const PROTECTED_RESOURCE_PATH = '/.well-known/oauth-protected-resource'
export const AUTHORIZATION_SERVER_PATH = '/.well-known/oauth-authorization-server'

/** This site's issuer: the origin of the request, as the app sees it. */
export function oauthIssuer(event: H3Event): string {
  return getRequestURL(event).origin
}

export function protectedResourceMetadata(issuer: string) {
  return {
    resource: mcpResourceUrl(issuer),
    authorization_servers: [issuer],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'NuxFlow MCP',
  }
}

export function authorizationServerMetadata(issuer: string) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/_nuxflow/oauth/authorize`,
    token_endpoint: `${issuer}/_nuxflow/oauth/token`,
    revocation_endpoint: `${issuer}/_nuxflow/oauth/revoke`,
    scopes_supported: [...OAUTH_SCOPES],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  }
}

/** Where the MCP endpoint's metadata is (the path-based form, RFC 9728 §3.1). */
export function protectedResourceMetadataUrl(issuer: string): string {
  return `${issuer}${PROTECTED_RESOURCE_PATH}${MCP_RESOURCE_PATH}`
}

/** The challenge on a 401 from the MCP endpoint, so an app knows where to sign in. */
export function mcpUnauthorizedChallenge(issuer: string): string {
  return `Bearer resource_metadata="${protectedResourceMetadataUrl(issuer)}", scope="read:content write:content"`
}

/** The challenge on a 403 when a connected app needs more than it was allowed. */
export function mcpInsufficientScopeChallenge(issuer: string, scopes: string[]): string {
  return `Bearer error="insufficient_scope", scope="${scopes.join(' ')}", resource_metadata="${protectedResourceMetadataUrl(issuer)}", error_description="This needs permission the app wasn't given"`
}
