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
import { shareImagePath, shareImageVersion } from '../../shared/lib/share-image'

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
const db = () => getCurrentTestDb()
const ids: Record<string, string> = {}

function og(siteId: string, id: string, v: string) {
  return createMockEvent({ siteId, params: { file: `${id}.png` }, query: { v } }) as unknown as H3Event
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
})
afterAll(teardownTestDb)

describe('the share image route', () => {
  it('draws a published public page at its current version, in the site look', async () => {
    const look = await loadShareImageLook(db(), SITE, ids.live!, shareImageVersion('Rye bread'))
    expect(look).toEqual({ title: 'Rye bread', siteName: 'Share Bakery', host: 'share.localhost', accent: '#123456', dark: true, font: 'Lora' })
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

  it('builds the same address the page API hands out', () => {
    expect(shareImagePath(ids.live!, 'Rye bread')).toBe(`/_nuxflow/og/${ids.live}.png?v=${shareImageVersion('Rye bread')}`)
  })
})
