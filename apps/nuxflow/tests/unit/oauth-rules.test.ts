import { describe, it, expect } from 'vitest'
import {
  checkClientMetadata, isAllowedRedirectUri, isClientIdUrl, isThisResource, mcpResourceUrl,
  parseOAuthScopes, redirectLooksForeign, redirectUriListed, redirectWith,
} from '../../shared/lib/oauth'

// The rules for AI apps connecting by OAuth (shared/lib/oauth.ts, plan 26).

describe('scopes', () => {
  it('defaults to read and write, and drops what it doesn\'t know', () => {
    expect(parseOAuthScopes(undefined)).toEqual(['read:content', 'write:content'])
    expect(parseOAuthScopes('  ')).toEqual(['read:content', 'write:content'])
    expect(parseOAuthScopes('manage:plugins read:personal read:content')).toEqual(['read:content', 'read:personal'])
    expect(parseOAuthScopes('openid profile')).toEqual([])
  })
})

describe('resource', () => {
  it('is the site\'s MCP endpoint', () => {
    expect(mcpResourceUrl('https://a.test/')).toBe('https://a.test/api/v1/mcp')
    expect(isThisResource('https://a.test/api/v1/mcp/', 'https://a.test')).toBe(true)
    expect(isThisResource('https://b.test/api/v1/mcp', 'https://a.test')).toBe(false)
    expect(isThisResource('https://a.test/api/v1/mcp?x=1', 'https://a.test')).toBe(false)
  })
})

describe('client ids and redirects', () => {
  it('needs an https client id with a path', () => {
    expect(isClientIdUrl('https://app.example/client.json')).toBe(true)
    expect(isClientIdUrl('https://app.example/')).toBe(false)
    expect(isClientIdUrl('http://app.example/client.json')).toBe(false)
    expect(isClientIdUrl('https://u:p@app.example/c')).toBe(false)
    expect(isClientIdUrl('https://app.example/c#x')).toBe(false)
  })

  it('allows https redirects and http only to this computer', () => {
    expect(isAllowedRedirectUri('https://app.example/cb')).toBe(true)
    expect(isAllowedRedirectUri('http://127.0.0.1:3000/cb')).toBe(true)
    expect(isAllowedRedirectUri('http://localhost/cb')).toBe(true)
    expect(isAllowedRedirectUri('http://app.example/cb')).toBe(false)
    expect(isAllowedRedirectUri('javascript:alert(1)')).toBe(false)
    expect(isAllowedRedirectUri('https://app.example/cb#x')).toBe(false)
  })

  it('matches listed redirects exactly, except a loopback port', () => {
    expect(redirectUriListed('https://app.example/cb', ['https://app.example/cb'])).toBe(true)
    expect(redirectUriListed('https://app.example/cb/', ['https://app.example/cb'])).toBe(false)
    expect(redirectUriListed('http://127.0.0.1:51234/cb', ['http://127.0.0.1/cb'])).toBe(true)
    expect(redirectUriListed('http://127.0.0.1:51234/other', ['http://127.0.0.1/cb'])).toBe(false)
    expect(redirectUriListed('http://localhost:5000/cb', ['http://127.0.0.1/cb'])).toBe(false)
  })

  it('warns when the code goes somewhere other than the app', () => {
    expect(redirectLooksForeign('https://app.example/cb', 'app.example')).toBe(false)
    expect(redirectLooksForeign('https://auth.app.example/cb', 'app.example')).toBe(false)
    expect(redirectLooksForeign('https://evil.example/cb', 'app.example')).toBe(true)
    expect(redirectLooksForeign('http://127.0.0.1:9000/cb', 'app.example')).toBe(false)
  })

  it('adds the answer, keeping the app\'s own query', () => {
    const url = new URL(redirectWith('https://app.example/cb?keep=1', { code: 'abc', state: null, iss: 'https://a.test' }))
    expect(url.searchParams.get('keep')).toBe('1')
    expect(url.searchParams.get('code')).toBe('abc')
    expect(url.searchParams.has('state')).toBe(false)
  })
})

describe('client metadata documents', () => {
  const url = 'https://app.example/client.json'
  const good = { client_id: url, client_name: ' Example AI ', redirect_uris: ['https://app.example/cb', 'http://evil.example/cb'] }

  it('accepts a public client and keeps only usable redirects', () => {
    expect(checkClientMetadata(good, url)).toEqual({ clientId: url, clientName: 'Example AI', clientHost: 'app.example', redirectUris: ['https://app.example/cb'] })
  })

  it('refuses a document for another id, with no name or redirects, or wanting a secret', () => {
    expect(checkClientMetadata({ ...good, client_id: 'https://other.example/c.json' }, url)).toHaveProperty('problem')
    expect(checkClientMetadata({ ...good, client_name: '' }, url)).toHaveProperty('problem')
    expect(checkClientMetadata({ ...good, redirect_uris: ['http://evil.example/cb'] }, url)).toHaveProperty('problem')
    expect(checkClientMetadata({ ...good, token_endpoint_auth_method: 'private_key_jwt' }, url)).toHaveProperty('problem')
    expect(checkClientMetadata([], url)).toHaveProperty('problem')
  })
})
