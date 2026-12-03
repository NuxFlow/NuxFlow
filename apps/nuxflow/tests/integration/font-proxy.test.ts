/**
 * The privacy font proxy: /_nuxflow/fonts.css fetches Google's stylesheet for allow-listed
 * fonts only and points its font files at /_nuxflow/font-file, which only ever fetches
 * fonts.gstatic.com font paths.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import { createMockEvent } from '../helpers/event'
import cssHandler from '../../server/routes/_nuxflow/fonts.css.get'
import fileHandler from '../../server/routes/_nuxflow/font-file.get'

type Handler = (e: H3Event) => Promise<unknown>

const ev = (query: Record<string, string>) => createMockEvent({ query })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('GET /_nuxflow/fonts.css', () => {
  it('fetches only allow-listed fonts and rewrites gstatic URLs to the local font route', async () => {
    const fetchMock = vi.fn(async () => new Response(
      '@font-face { font-family: Inter; src: url(https://fonts.gstatic.com/s/inter/v13/abc.woff2) format("woff2"); }',
      { status: 200 },
    ))
    vi.stubGlobal('fetch', fetchMock)

    const e = ev({ f: 'Inter, Comic Sans, DM Sans' })
    const css = await (cssHandler as Handler)(e as unknown as H3Event) as string

    const [url] = fetchMock.mock.calls[0] as unknown as [string]
    expect(url.startsWith('https://fonts.googleapis.com/css2?')).toBe(true)
    expect(url).toContain('family=Inter')
    expect(url).toContain('family=DM+Sans')
    expect(url).not.toContain('Comic')
    expect(css).toContain('url(/_nuxflow/font-file?p=%2Fs%2Finter%2Fv13%2Fabc.woff2)')
    expect(css).not.toContain('gstatic')
    expect(e._responseHeaders['content-type'] ?? e._responseHeaders['Content-Type']).toContain('text/css')
  })

  it('refuses when no requested font is on the list, without fetching', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect((cssHandler as Handler)(ev({ f: 'Evil Font' }) as unknown as H3Event)).rejects.toMatchObject({ statusCode: 400 })
    await expect((cssHandler as Handler)(ev({}) as unknown as H3Event)).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('502s when Google fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })))
    await expect((cssHandler as Handler)(ev({ f: 'Inter' }) as unknown as H3Event)).rejects.toMatchObject({ statusCode: 502 })
  })
})

describe('GET /_nuxflow/font-file', () => {
  it('streams a gstatic font with the right type and a long cache', async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const res = await (fileHandler as Handler)(ev({ p: '/s/inter/v13/abc.woff2' }) as unknown as H3Event) as Response
    expect(fetchMock).toHaveBeenCalledWith('https://fonts.gstatic.com/s/inter/v13/abc.woff2')
    expect(res.headers.get('content-type')).toBe('font/woff2')
    expect(res.headers.get('cache-control')).toContain('immutable')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it.each([
    ['not a font', '/s/inter/v13/abc.js'],
    ['outside /s/', '/x/abc.woff2'],
    ['path traversal', '/s/../../evil.woff2'],
    ['another host', 'https://evil.example/s/a.woff2'],
    ['query string', '/s/a.woff2?x=1'],
  ])('refuses %s without fetching', async (_label, p) => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect((fileHandler as Handler)(ev({ p }) as unknown as H3Event)).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('passes a 404 through and turns other failures into 502', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })))
    await expect((fileHandler as Handler)(ev({ p: '/s/a.woff2' }) as unknown as H3Event)).rejects.toMatchObject({ statusCode: 404 })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })))
    await expect((fileHandler as Handler)(ev({ p: '/s/a.woff2' }) as unknown as H3Event)).rejects.toMatchObject({ statusCode: 502 })
  })
})
