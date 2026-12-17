/**
 * /_nuxflow/og/<id>.png (SEO audit C3): only a published, public page at its current
 * version gets a picture; the page API names it only for pages with no image of their own.
 * The WebAssembly renderer only exists in the Worker build, so it's stood in for here (the
 * real one is covered by tests/e2e/share-image.spec.ts).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedContentItem, seedContentType, seedSetting, seedSite } from '../helpers/seed'
import { shareImagePath, shareImageVersion, type ShareImageNode } from '../../shared/lib/share-image'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
const render = vi.fn(async () => new Uint8Array([0x89, 0x50, 0x4E, 0x47]))
vi.mock('../../server/utils/share-image-render', () => ({ renderShareImagePng: render }))
vi.mock('../../server/utils/share-image', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadShareImageFonts: vi.fn(async () => [{ name: 'Heading', data: new ArrayBuffer(8), weight: 700 }]),
}))

const { default: ogHandler } = await import('../../server/routes/_nuxflow/og/[file].get')
const { loadShareImageLook, loadGoogleFont } = await import('../../server/utils/share-image')

const SITE = 'site-share-image'
const OFF = 'site-share-image-off'
const LOGO = 'site-share-image-logo'
const LOGO_URL = `/_nuxflow/media/${LOGO}/logo.png`

/** The first 24 bytes of a PNG of this size — all extractImageDimensions() reads. */
function pngHeader(width: number, height: number): Uint8Array {
  const b = new Uint8Array(24)
  b.set([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  new DataView(b.buffer).setUint32(16, width)
  new DataView(b.buffer).setUint32(20, height)
  return b
}
const bucket = {
  get: vi.fn(async (key: string) => key === `${LOGO}/logo.png`
    ? { size: 24, arrayBuffer: async () => pngHeader(300, 100).buffer }
    : null),
}
function hasImage(node: ShareImageNode | string): boolean {
  if (typeof node === 'string') return false
  if (node.type === 'img') return true
  const kids = node.props.children
  return kids !== undefined && (Array.isArray(kids) ? kids : [kids]).some(hasImage)
}
const db = () => getCurrentTestDb()
const ids: Record<string, string> = {}

function og(siteId: string, id: string, v: string) {
  const event = createMockEvent({ siteId, params: { file: `${id}.png` }, query: { v } }) as unknown as H3Event
  ;(event.context as Record<string, unknown>).cloudflare = { env: { MEDIA_BUCKET: bucket } }
  return event
}

beforeAll(async () => {
  await initTestDb()
  await seedSite(db(), { id: SITE, domain: 'share.localhost', name: 'Share Bakery' })
  await seedSite(db(), { id: OFF, domain: 'share-off.localhost' })
  await seedSetting(db(), SITE, 'theme.primary_color', '#123456')
  await seedSetting(db(), SITE, 'theme.dark_mode', 'dark')
  await seedSetting(db(), SITE, 'theme.font_heading', 'Lora')
  await seedSetting(db(), OFF, 'seo.auto_share_images', false)
  const t = await seedContentType(db(), SITE)
  const t2 = await seedContentType(db(), OFF)
  ids.live = await seedContentItem(db(), SITE, t, { title: 'Rye bread' })
  ids.draft = await seedContentItem(db(), SITE, t, { title: 'Draft', status: 'draft' })
  ids.members = await seedContentItem(db(), SITE, t, { title: 'Members', visibility: 'members' })
  ids.off = await seedContentItem(db(), OFF, t2, { title: 'Off' })
  await seedSite(db(), { id: LOGO, domain: 'share-logo.localhost', name: 'Logo Bakery' })
  await seedSetting(db(), LOGO, 'appearance.logo_url', LOGO_URL)
  const t3 = await seedContentType(db(), LOGO)
  ids.described = await seedContentItem(db(), LOGO, t3, {
    title: 'Seeded loaves',
    excerpt: 'An excerpt that loses to the SEO description.',
    seoDescription: 'Four seeds,  one long   proof.',
  })
  ids.social = await seedContentItem(db(), LOGO, t3, {
    title: 'Social',
    seoDescription: 'Not this one.',
    settings: { socialDescription: 'The share description wins.' },
  })
})
afterAll(teardownTestDb)

describe('the share image route', () => {
  it('draws a published public page at its current version, in the site look', async () => {
    const look = await loadShareImageLook(db(), SITE, ids.live!, shareImageVersion('Rye bread'))
    expect(look).toEqual({ title: 'Rye bread', description: '', siteName: 'Share Bakery', host: 'share.localhost', accent: '#123456', dark: true, font: 'Lora', logoUrl: null })
    const res = await (ogHandler as (e: H3Event) => Promise<Response>)(og(SITE, ids.live!, shareImageVersion('Rye bread')))
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('cache-control')).toContain('immutable')
    expect(render).toHaveBeenCalledTimes(1)
  })

  it('404s an old version, a draft, a members page, another site and a site that turned it off', async () => {
    const cases: [string, string, string][] = [
      [SITE, ids.live!, shareImageVersion('Old title')],
      [SITE, ids.draft!, shareImageVersion('Draft')],
      [SITE, ids.members!, shareImageVersion('Members')],
      [OFF, ids.live!, shareImageVersion('Rye bread')],
      [OFF, ids.off!, shareImageVersion('Off')],
    ]
    for (const [site, id, v] of cases) {
      await expect((ogHandler as (e: H3Event) => Promise<Response>)(og(site, id, v))).rejects.toMatchObject({ statusCode: 404 })
    }
    await expect((ogHandler as (e: H3Event) => Promise<Response>)(og(SITE, 'not-an-id', 'abc'))).rejects.toMatchObject({ statusCode: 404 })
  })

  it('reads a TrueType font address out of the Google Fonts CSS', async () => {
    const calls: string[] = []
    const fetcher = (async (url: string) => {
      calls.push(url)
      return url.startsWith('https://fonts.googleapis.com')
        ? new Response('@font-face { src: url(https://fonts.gstatic.com/l/font?kit=abc) format(\'truetype\'); }')
        : new Response(new Uint8Array([1, 2, 3]))
    }) as unknown as typeof fetch
    const data = await loadGoogleFont('Lora', 700, 'Rye', fetcher)
    expect(data?.byteLength).toBe(3)
    expect(calls[0]).toContain('family=Lora:wght@700&text=Rye')
    expect(await loadGoogleFont('Lora', 700, 'x', (async () => new Response('nope', { status: 400 })) as unknown as typeof fetch)).toBeNull()
  })

  it('puts the page description under the title, and its version in the address', async () => {
    const v = shareImageVersion('Seeded loaves', 'Four seeds, one long proof.')
    const look = await loadShareImageLook(db(), LOGO, ids.described!, v)
    expect(look).toMatchObject({ description: 'Four seeds, one long proof.', logoUrl: LOGO_URL })
    // The title-only address is out of date once a description exists.
    expect(await loadShareImageLook(db(), LOGO, ids.described!, shareImageVersion('Seeded loaves'))).toBeNull()
    const social = await loadShareImageLook(db(), LOGO, ids.social!, shareImageVersion('Social', 'The share description wins.'))
    expect(social?.description).toBe('The share description wins.')
  })

  it('draws the site logo from its own storage, and draws without it when the logo fails', async () => {
    const v = shareImageVersion('Seeded loaves', 'Four seeds, one long proof.')
    render.mockClear()
    await (ogHandler as (e: H3Event) => Promise<Response>)(og(LOGO, ids.described!, v))
    const drawn = (render.mock.calls[0] as unknown as [ShareImageNode])[0]
    expect(hasImage(drawn)).toBe(true)

    render.mockClear()
    render.mockRejectedValueOnce(new Error('satori could not read it'))
    const res = await (ogHandler as (e: H3Event) => Promise<Response>)(og(LOGO, ids.described!, v))
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(render).toHaveBeenCalledTimes(2)
    expect(hasImage((render.mock.calls[1] as unknown as [ShareImageNode])[0])).toBe(false)
  })

  it('never reads another site\'s file as the logo', async () => {
    const { loadShareImageLogo } = await import('../../server/utils/share-image')
    const event = og(LOGO, ids.described!, 'x')
    expect(await loadShareImageLogo(event, LOGO, `/_nuxflow/media/${SITE}/logo.png`, 'https://share-logo.localhost')).toBeNull()
    expect(await loadShareImageLogo(event, LOGO, LOGO_URL, 'https://share-logo.localhost')).toMatchObject({ width: 300, height: 100 })
  })

  it('builds the same address the page API hands out', () => {
    expect(shareImagePath(ids.live!, 'Rye bread')).toBe(`/_nuxflow/og/${ids.live}.png?v=${shareImageVersion('Rye bread')}`)
  })

  it('keys its edge cache on the path and version only, so junk query strings can\'t force a redraw', async () => {
    const keys: string[] = []
    vi.stubGlobal('caches', { default: { match: vi.fn(async (req: Request) => { keys.push(req.url) }), put: vi.fn(async () => {}) } })
    try {
      const v = shareImageVersion('Rye bread')
      for (const junk of ['', '&x=1', '&x=2&y=3']) {
        const event = og(SITE, ids.live!, v)
        ;(event as unknown as { _path: string })._path = `/_nuxflow/og/${ids.live}.png?v=${v}${junk}`
        ;(event.context as Record<string, unknown>).cloudflare = { env: { MEDIA_BUCKET: bucket }, request: {}, context: { waitUntil: () => {} } }
        await (ogHandler as (e: H3Event) => Promise<Response>)(event)
      }
      expect(keys).toHaveLength(3)
      expect(new Set(keys).size).toBe(1)
      expect(keys[0]).not.toContain('x=')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
