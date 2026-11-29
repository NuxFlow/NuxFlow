import { describe, it, expect, vi, afterEach } from 'vitest'
import { type ApiError, apiDelete, resolveAuth } from '../src/utils/api'

describe('CLI API utilities', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    delete process.env.NUXFLOW_SITE
    delete process.env.NUXFLOW_API_KEY
  })

  it('resolves auth from args or env and strips trailing slash', () => {
    expect(resolveAuth({ site: 'https://example.com/', 'api-key': 'nf_123' })).toEqual({
      site: 'https://example.com',
      apiKey: 'nf_123',
    })

    process.env.NUXFLOW_SITE = 'http://localhost:8787/'
    process.env.NUXFLOW_API_KEY = 'nf_local'
    expect(resolveAuth({})).toEqual({
      site: 'http://localhost:8787',
      apiKey: 'nf_local',
    })
  })

  it('rejects plain http:// for non-local hosts', () => {
    expect(() => resolveAuth({ site: 'http://example.com', 'api-key': 'nf_123' }))
      .toThrow(/https:\/\//)
  })

  it('throws ApiError on 404 for DELETE instead of swallowing it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: 'Not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      }),
    ))

    await expect(apiDelete('https://example.com', '/api/v1/themes/missing', 'nf_123'))
      .rejects.toMatchObject({ status: 404 } satisfies Partial<ApiError>)
  })
})
