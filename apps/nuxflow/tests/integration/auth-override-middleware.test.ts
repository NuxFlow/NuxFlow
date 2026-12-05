import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import { createMockEvent } from '../helpers/event'

const rateLimitMock = vi.fn().mockResolvedValue(undefined)
vi.mock('../../server/utils/rate-limit', () => ({
  rateLimit: (...args: unknown[]) => rateLimitMock(...args),
}))

// The middleware hands everything it doesn't reject to Better Auth; a stub handler is
// enough to observe that hand-off without building a real auth instance.
const authHandlerMock = vi.fn().mockResolvedValue('handled-by-better-auth')
;(globalThis as Record<string, unknown>).getOrCreateBetterAuth = async () => ({ handler: authHandlerMock, api: { getSession: async () => currentSession } })
let currentSession: { user: { id: string; email: string } } | null = null

vi.mock('h3', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    toWebRequest: () => new Request('http://localhost/'),
    sendRedirect: (_e: unknown, location: string, code: number) => ({ redirect: location, code }),
  }
})

const { default: middleware } = await import('../../server/middleware/04.auth-override')

type Handler = (e: H3Event) => Promise<unknown>

// The raw path, query string included; the middleware reads it through getRequestURL()
// (stubbed off `_path`), as on a real request.
function mkEvent(rawPath: string, method = 'POST') {
  const event = createMockEvent({ path: rawPath, method, headers: { host: 'localhost' } })
  return Object.assign(event, { method }) as unknown as H3Event
}

beforeEach(() => {
  rateLimitMock.mockClear()
  authHandlerMock.mockClear()
  currentSession = null
})

describe('04.auth-override middleware', () => {
  it('rate-limits sign-in', async () => {
    await (middleware as Handler)(mkEvent('/api/auth/sign-in/email'))
    expect(rateLimitMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ keyPrefix: 'auth:/api/auth/sign-in/email' }))
  })

  // The full path includes the query string; keying the limit lookup on it let
  // `?anything` skip the limit while Better Auth still processed the sign-in.
  it('still rate-limits sign-in when a query string is appended', async () => {
    await (middleware as Handler)(mkEvent('/api/auth/sign-in/email?bypass=1'))
    expect(rateLimitMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ keyPrefix: 'auth:/api/auth/sign-in/email' }))
  })

  it('still rate-limits password-reset requests with a trailing slash', async () => {
    await (middleware as Handler)(mkEvent('/api/auth/request-password-reset/'))
    expect(rateLimitMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ keyPrefix: 'auth:/api/auth/request-password-reset' }))
  })

  // Better Auth's own sign-up ignores the per-site registration setting; leaving it open
  // let anyone pre-register an address before its owner was invited.
  it('blocks Better Auth\'s own sign-up endpoint, with or without a query string', async () => {
    for (const path of ['/api/auth/sign-up/email', '/api/auth/sign-up/email?x=1', '/api/auth/sign-up/email/']) {
      await expect((middleware as Handler)(mkEvent(path))).rejects.toMatchObject({ statusCode: 404 })
    }
    expect(authHandlerMock).not.toHaveBeenCalled()
  })

  // Needs no sign-in and emails any unverified account; registration calls it in-process,
  // which never passes through this middleware.
  it('blocks the public verification-email endpoint, with or without a query string', async () => {
    for (const path of ['/api/auth/send-verification-email', '/api/auth/send-verification-email?x=1', '/api/auth/send-verification-email/']) {
      await expect((middleware as Handler)(mkEvent(path))).rejects.toMatchObject({ statusCode: 404 })
    }
    expect(authHandlerMock).not.toHaveBeenCalled()
  })

  it('passes other auth routes through to Better Auth', async () => {
    await expect((middleware as Handler)(mkEvent('/api/auth/get-session', 'GET'))).resolves.toBe('handled-by-better-auth')
  })

  it('ignores non-auth paths', async () => {
    await expect((middleware as Handler)(mkEvent('/api/v1/content', 'GET'))).resolves.toBeUndefined()
    expect(authHandlerMock).not.toHaveBeenCalled()
  })
})

// A token shaped like Better Auth's (header.claims.signature); the signature is Better Auth's
// to check, so the middleware only reads the claims.
function verifyLink(claims: Record<string, unknown>) {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
  const token = `${b64({ alg: 'HS256' })}.${b64(claims)}.sig`
  return `/api/auth/verify-email?${new URLSearchParams({ token, callbackURL: '/login?verified=1&site=site-1' })}`
}

describe('confirm-your-email links', () => {
  it("sends someone who isn't signed in to sign in first, coming back to the link", async () => {
    const link = verifyLink({ email: 'victim@example.com' })
    const res = await (middleware as Handler)(mkEvent(link, 'GET')) as { redirect: string, code: number }
    expect(authHandlerMock).not.toHaveBeenCalled()
    const to = new URL(res.redirect, 'http://x')
    expect(to.pathname).toBe('/login')
    expect(to.searchParams.get('next')).toBe(link)
    expect(to.searchParams.get('redirect')).toBe(link)
    expect(to.searchParams.get('confirmEmail')).toBe('1')
    expect(to.searchParams.get('site')).toBe('site-1')
  })

  it('refuses it to a different account than the one it was sent about', async () => {
    currentSession = { user: { id: 'u-other', email: 'someone@example.com' } }
    const res = await (middleware as Handler)(mkEvent(verifyLink({ email: 'victim@example.com' }), 'GET')) as { redirect: string }
    expect(new URL(res.redirect, 'http://x').searchParams.get('confirmEmail')).toBe('other')
    expect(authHandlerMock).not.toHaveBeenCalled()
  })

  it("lets the account's own signed-in owner confirm it", async () => {
    currentSession = { user: { id: 'u-1', email: 'Owner@Example.com' } }
    await expect((middleware as Handler)(mkEvent(verifyLink({ email: 'owner@example.com' }), 'GET'))).resolves.toBe('handled-by-better-auth')
  })

  it('checks an email-change link against the account it belongs to, not the address', async () => {
    currentSession = { user: { id: 'attacker', email: 'attacker@example.com' } }
    const link = verifyLink({ email: 'attacker@example.com', updateTo: 'victim@example.com', userId: 'attacker', requestType: 'change-email-verification' })
    // The victim opening it isn't signed in as that account...
    currentSession = null
    expect(await (middleware as Handler)(mkEvent(link, 'GET'))).toMatchObject({ redirect: expect.stringContaining('/login?') })
    // ...the account's owner is.
    currentSession = { user: { id: 'attacker', email: 'attacker@example.com' } }
    await expect((middleware as Handler)(mkEvent(link, 'GET'))).resolves.toBe('handled-by-better-auth')
  })

  it('leaves an unreadable token for Better Auth to refuse', async () => {
    await expect((middleware as Handler)(mkEvent('/api/auth/verify-email?token=junk', 'GET'))).resolves.toBe('handled-by-better-auth')
  })
})
