import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { media } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedContentItem, seedContentType, seedRole, seedSite, seedUser } from '../helpers/seed'
import uploadHandler from '../../server/api/v1/media/upload.post'
import listMediaHandler from '../../server/api/v1/media/index.get'
import deleteMediaHandler from '../../server/api/v1/media/[id].delete'
import missingVariantsHandler from '../../server/api/v1/media/variants/missing.get'
import attachVariantsHandler from '../../server/api/v1/media/[id]/variants.post'
import publicPageHandler from '../../server/api/public/pages/[...slug].get'
import { rewriteR2PublicUrl } from '../../server/utils/media-references'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
  0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x07, 0x80, 0x00, 0x00, 0x04, 0x38, // 1920x1080
  0x08, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
])
const TINY_WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50])

function createMockR2() {
  const store = new Map<string, ArrayBuffer>()
  return {
    store,
    bucket: {
      put: vi.fn(async (key: string, body: ArrayBuffer | Uint8Array | ReadableStream) => {
        if (body instanceof ArrayBuffer) store.set(key, body)
        else if (body instanceof Uint8Array) store.set(key, body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength))
        else store.set(key, new ArrayBuffer(4))
        return { key }
      }),
      delete: vi.fn(async (key: string) => { store.delete(key) }),
      head: vi.fn(async (key: string) => (store.has(key) ? { key } : null)),
      get: vi.fn(async (key: string) => (store.has(key) ? { arrayBuffer: async () => store.get(key)! } : null)),
      list: vi.fn(async () => ({ objects: [], truncated: false })),
    },
  }
}

const SITE = 'site-media-variants-01'
let adminId: string
let r2: ReturnType<typeof createMockR2>

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'media-variants.localhost' })
  adminId = await seedUser(db, { name: 'Admin', email: 'admin@media-variants.test' })
  await seedRole(db, adminId, SITE, 'admin')
  r2 = createMockR2()
})

afterAll(async () => {
  await teardownTestDb()
})

function authedEvent(opts: Parameters<typeof createMockEvent>[0] = {}): H3Event {
  const ev = createMockEvent({
    siteId: SITE,
    session: { user: { id: adminId, email: 'admin@media-variants.test', name: 'Admin' } },
    ...opts,
  })
  ;(ev.context as Record<string, unknown>).cloudflare = { env: { MEDIA_BUCKET: r2.bucket } }
  return ev
}

describe('responsive image variants (integration)', () => {
  it('stores uploaded variants on R2, returns them in list and public page, rewrites URLs on R2 domain change, and deletes variants with the file', async () => {
    const db = getCurrentTestDb()
    const fd = new FormData()
    fd.append('file', new File([TINY_PNG], 'photo.png', { type: 'image/png' }))
    fd.append('variant_400', new File([TINY_WEBP], 'photo-400w.webp', { type: 'image/webp' }))
    fd.append('variant_960', new File([TINY_WEBP], 'photo-960w.webp', { type: 'image/webp' }))

    const uploaded = await uploadHandler(authedEvent({ method: 'POST', formData: fd })) as {
      id: string
      url: string
      variants: Record<string, { key: string; url: string }>
    }

    expect(uploaded.variants['400']?.key).toBe(`${SITE}/${uploaded.id}-400w.webp`)
    expect(uploaded.variants['960']?.key).toBe(`${SITE}/${uploaded.id}-960w.webp`)
    expect(r2.store.has(`${SITE}/${uploaded.id}-400w.webp`)).toBe(true)
    expect(r2.store.has(`${SITE}/${uploaded.id}-960w.webp`)).toBe(true)

    const listed = await listMediaHandler(authedEvent({ method: 'GET' })) as { files: Array<{ id: string; variants?: Record<string, { url: string }> }> }
    expect(listed.files[0]?.variants?.['400']?.url).toBe(`/_nuxflow/media/${SITE}/${uploaded.id}-400w.webp`)

    // Public page referencing this image receives mediaVariants for srcset
    const pageTypeId = await seedContentType(db, SITE, { slug: 'page', name: 'Page' })
    await seedContentItem(db, SITE, pageTypeId, {
      slug: 'gallery-page',
      title: 'Gallery',
      status: 'published',
      ogImage: uploaded.url,
      content: { type: 'canvas', blocks: [{ type: 'canvas-image', props: { src: { url: uploaded.url, width: 1920, height: 1080 } } }] },
    })
    const pubEv = createMockEvent({ siteId: SITE, params: { slug: 'gallery-page' } })
    const pubPage = await publicPageHandler(pubEv) as { mediaVariants?: Record<string, Record<string, string>> }
    expect(pubPage.mediaVariants?.[uploaded.url]).toEqual({
      400: `/_nuxflow/media/${SITE}/${uploaded.id}-400w.webp`,
      960: `/_nuxflow/media/${SITE}/${uploaded.id}-960w.webp`,
    })

    // Changing R2 public URL rewrites both media.url and variant URLs
    await rewriteR2PublicUrl(authedEvent(), SITE, '', 'https://cdn.example.com')
    const [afterRewrite] = await db.select().from(media).where(eq(media.id, uploaded.id))
    expect(afterRewrite?.url).toBe(`https://cdn.example.com/${SITE}/${uploaded.id}.png`)
    expect(afterRewrite?.variants?.['400']?.url).toBe(`https://cdn.example.com/${SITE}/${uploaded.id}-400w.webp`)

    // Deleting the media row deletes both the original and all variant blobs from R2
    await deleteMediaHandler(authedEvent({ method: 'DELETE', params: { id: uploaded.id }, query: { force: '1' } }))
    expect(r2.store.has(`${SITE}/${uploaded.id}.png`)).toBe(false)
    expect(r2.store.has(`${SITE}/${uploaded.id}-400w.webp`)).toBe(false)
    expect(r2.store.has(`${SITE}/${uploaded.id}-960w.webp`)).toBe(false)
  })

  it('lists missing R2 raster images and attaches backfilled variants (or marks small images as none)', async () => {
    const db = getCurrentTestDb()
    await db.insert(media).values([
      {
        id: 'm-large',
        siteId: SITE,
        uploadedBy: adminId,
        filename: `${SITE}/m-large.jpg`,
        originalName: 'large.jpg',
        mimeType: 'image/jpeg',
        size: 500_000,
        width: 2400,
        height: 1600,
        url: `/_nuxflow/media/${SITE}/m-large.jpg`,
        storageProvider: 'r2',
        storageKey: `${SITE}/m-large.jpg`,
      },
      {
        id: 'm-small',
        siteId: SITE,
        uploadedBy: adminId,
        filename: `${SITE}/m-small.png`,
        originalName: 'icon.png',
        mimeType: 'image/png',
        size: 5_000,
        width: 200,
        height: 200,
        url: `/_nuxflow/media/${SITE}/m-small.png`,
        storageProvider: 'r2',
        storageKey: `${SITE}/m-small.png`,
      },
      {
        id: 'm-unknown-dim',
        siteId: SITE,
        uploadedBy: adminId,
        filename: `${SITE}/m-unknown-dim.png`,
        originalName: 'unknown.png',
        mimeType: 'image/png',
        size: 8_000,
        width: null,
        height: null,
        url: `/_nuxflow/media/${SITE}/m-unknown-dim.png`,
        storageProvider: 'r2',
        storageKey: `${SITE}/m-unknown-dim.png`,
      },
    ])

    const missing1 = await missingVariantsHandler(authedEvent({ method: 'GET' })) as { total: number; items: Array<{ id: string }> }
    expect(missing1.total).toBe(2)
    expect(missing1.items.map(i => i.id).sort()).toEqual(['m-large', 'm-unknown-dim'])

    // Attach variants to m-large
    const fd1 = new FormData()
    fd1.append('variant_400', new File([TINY_WEBP], 'large-400w.webp', { type: 'image/webp' }))
    const attached = await attachVariantsHandler(authedEvent({ method: 'POST', params: { id: 'm-large' }, formData: fd1 })) as { variants: Record<string, { url: string }> }
    expect(attached.variants['400']?.url).toBe(`/_nuxflow/media/${SITE}/m-large-400w.webp`)

    // Mark m-unknown-dim as none=1 (e.g. turned out to be <= 400px)
    const fd2 = new FormData()
    fd2.append('none', '1')
    fd2.append('width', '300')
    fd2.append('height', '200')
    await attachVariantsHandler(authedEvent({ method: 'POST', params: { id: 'm-unknown-dim' }, formData: fd2 }))

    const missing2 = await missingVariantsHandler(authedEvent({ method: 'GET' })) as { total: number; items: Array<{ id: string }> }
    expect(missing2.total).toBe(0)
    expect(missing2.items).toEqual([])
  })
})
