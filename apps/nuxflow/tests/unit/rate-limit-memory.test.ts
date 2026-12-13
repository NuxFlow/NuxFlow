import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { H3Event } from 'h3'

// --- mocks set up before any module import ---

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }))

vi.mock('../../server/utils/db', () => ({
  useDb: () => ({ get: mockGet }),
}))

;(globalThis as Record<string, unknown>).createError = (opts: { statusCode?: number; message?: string; data?: unknown }) => {
  const err = new Error(opts.message ?? 'Error') as Error & { statusCode: number; data: unknown }
  err.statusCode = opts.statusCode ?? 500
  err.data = opts.data
  return err
}
;(globalThis as Record<string, unknown>).getHeader = (_: unknown, __: string): string | null => null

const { rateLimit } = await import('../../server/utils/rate-limit')

function mkEvent(ip = '127.0.0.1') {
  return {
    context: { siteId: 'site-rl-test' },
    _headers: { 'x-forwarded-for': ip },
  } as unknown as H3Event
}

function farFutureResetAt() {
  return new Date(Date.now() + 60_000).toISOString()
}

describe('rateLimit', () => {
  beforeEach(() => {
    mockGet.mockReset()
  })

  it('allows a request within the limit', async () => {
    mockGet.mockResolvedValueOnce({ count: 1, reset_at: farFutureResetAt() })
    await expect(rateLimit(mkEvent('10.0.0.1'), { limit: 5, windowMs: 60_000, keyPrefix: 'unit-a' }))
      .resolves.toMatchObject({ remaining: expect.any(Number) })
  })

  it('with perVisitor off, one address going over the limit blocks every address', async () => {
    // This file's getHeader stub answers null, which would make every caller the same visitor.
    const g = globalThis as Record<string, unknown>
    const stub = g.getHeader
    g.getHeader = (e: { _headers: Record<string, string> }, name: string) => e._headers[name] ?? null
    try {
      const opts = { limit: 1, windowMs: 60_000, keyPrefix: 'unit-shared', perVisitor: false }
      mockGet.mockResolvedValueOnce({ count: 2, reset_at: farFutureResetAt() })
      await expect(rateLimit(mkEvent('10.0.0.8'), opts)).rejects.toMatchObject({ statusCode: 429 })
      // Refused from the isolate's memory, with no database round trip.
      await expect(rateLimit(mkEvent('10.0.0.9'), opts)).rejects.toMatchObject({ statusCode: 429 })
      expect(mockGet).toHaveBeenCalledTimes(1)

      // Without the option, a different address is a different visitor.
      const perAddress = { limit: 1, windowMs: 60_000, keyPrefix: 'unit-per-address' }
      mockGet.mockResolvedValueOnce({ count: 2, reset_at: farFutureResetAt() })
      await expect(rateLimit(mkEvent('10.0.0.8'), perAddress)).rejects.toMatchObject({ statusCode: 429 })
      mockGet.mockResolvedValueOnce({ count: 1, reset_at: farFutureResetAt() })
      await expect(rateLimit(mkEvent('10.0.0.9'), perAddress)).resolves.toMatchObject({ remaining: expect.any(Number) })
    }
    finally {
      g.getHeader = stub
    }
  })

  it('allows exactly N requests before blocking, then throws 429 on the N+1th', async () => {
    const ip = '10.0.0.2'
    const opts = { limit: 3, windowMs: 60_000, keyPrefix: 'unit-b' }
    const resetAt = farFutureResetAt()

    mockGet
      .mockResolvedValueOnce({ count: 1, reset_at: resetAt })
      .mockResolvedValueOnce({ count: 2, reset_at: resetAt })
      .mockResolvedValueOnce({ count: 3, reset_at: resetAt })

    // Each allowed request says how many are left (the Restore tab shows it, QA GAP-022).
    for (let i = 0; i < 3; i++) {
      await expect(rateLimit(mkEvent(ip), opts)).resolves.toMatchObject({ remaining: 2 - i })
    }

    mockGet.mockResolvedValueOnce({ count: 4, reset_at: resetAt })
    await expect(rateLimit(mkEvent(ip), opts)).rejects.toMatchObject({ statusCode: 429 })
  })

  it('rejects with retryAfter data attached to the error', async () => {
    mockGet.mockResolvedValueOnce({ count: 2, reset_at: farFutureResetAt() })

    await rateLimit(mkEvent('10.0.0.4'), { limit: 1, windowMs: 60_000, keyPrefix: 'unit-d' }).catch((err) => {
      expect(err.statusCode).toBe(429)
      expect(err.data).toHaveProperty('retryAfter')
      expect(typeof err.data.retryAfter).toBe('number')
    })
  })

  it('fast-rejects from the isolate-local blocked cache without a second D1 call once blocked', async () => {
    const ip = '10.0.0.5'
    const opts = { limit: 1, windowMs: 60_000, keyPrefix: 'unit-e' }

    mockGet.mockResolvedValueOnce({ count: 2, reset_at: farFutureResetAt() })
    await expect(rateLimit(mkEvent(ip), opts)).rejects.toMatchObject({ statusCode: 429 })

    mockGet.mockClear()
    await expect(rateLimit(mkEvent(ip), opts)).rejects.toMatchObject({ statusCode: 429 })
    expect(mockGet).not.toHaveBeenCalled()
  })

  it('different keys (site/IP/prefix) are tracked independently', async () => {
    mockGet.mockResolvedValueOnce({ count: 1, reset_at: farFutureResetAt() })
    await expect(rateLimit(mkEvent('10.0.0.6'), { limit: 1, windowMs: 60_000, keyPrefix: 'unit-f' }))
      .resolves.toMatchObject({ remaining: expect.any(Number) })

    mockGet.mockResolvedValueOnce({ count: 1, reset_at: farFutureResetAt() })
    await expect(rateLimit(mkEvent('10.0.0.7'), { limit: 1, windowMs: 60_000, keyPrefix: 'unit-f' }))
      .resolves.toMatchObject({ remaining: expect.any(Number) })
  })
})
