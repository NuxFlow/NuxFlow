/**
 * POST /api/v1/media/:id/replace — swaps a library file for a new one in place: same media
 * id, new storage key, references in content rewritten, old blob deleted, audited.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { auditLogs, contentItems, media } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedContentItem, seedContentType, seedRole, seedSite, seedUser } from '../helpers/seed'
import uploadHandler from '../../server/api/v1/media/upload.post'
import replaceHandler from '../../server/api/v1/media/[id]/replace.post'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

function png(width: number, height: number): Uint8Array {
  const b = new Uint8Array([
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
    0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0, 0, 0, 0, 0, 0, 0, 0,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ])
  new DataView(b.buffer).setUint32(16, width)
  new DataView(b.buffer).setUint32(20, height)
  return b
}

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

const SITE = 'site-media-replace-01'
const OTHER = 'site-media-replace-02'
let editorId: string
let r2: ReturnType<typeof createMockR2>

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'media-replace.localhost' })
  await seedSite(db, { id: OTHER, domain: 'media-replace-other.localhost' })
  editorId = await seedUser(db, { name: 'Ed', email: 'ed@media-replace.test' })
  await seedRole(db, editorId, SITE, 'editor')
  await seedRole(db, editorId, OTHER, 'editor')
  r2 = createMockR2()
})

afterAll(teardownTestDb)

function ev(siteId: string, opts: Parameters<typeof createMockEvent>[0] = {}): H3Event {
  const e = createMockEvent({
    siteId,
    method: 'POST',
    session: { user: { id: editorId, email: 'ed@media-replace.test', name: 'Ed' } },
    ...opts,
  })
  ;(e.context as Record<string, unknown>).cloudflare = { env: { MEDIA_BUCKET: r2.bucket } }
  return e as unknown as H3Event
}

async function upload(siteId: string, name = 'old.png'): Promise<{ id: string; url: string }> {
  const fd = new FormData()
  fd.append('file', new File([png(100, 50)], name, { type: 'image/png' }))
  return await uploadHandler(ev(siteId, { formData: fd })) as { id: string; url: string }
}

function fileForm(file: File): FormData {
  const fd = new FormData()
  fd.append('file', file)
  return fd
}

describe('POST /api/v1/media/:id/replace', () => {
  it('stores the new file under a new key, keeps the id, rewrites references and deletes the old blob', async () => {
    const db = getCurrentTestDb()
    const original = await upload(SITE)
    const oldRow = (await db.query.media.findFirst({ where: eq(media.id, original.id) }))!
    expect(r2.store.has(oldRow.storageKey!)).toBe(true)

    const typeId = await seedContentType(db, SITE, { slug: 'post', name: 'Posts', singularName: 'Post' })
    const itemId = await seedContentItem(db, SITE, typeId, {
      ogImage: original.url,
      content: { type: 'doc', content: [{ type: 'image', attrs: { src: original.url } }] },
    })

    const res = await replaceHandler(ev(SITE, {
      params: { id: original.id },
      formData: fileForm(new File([png(640, 480)], 'new.png', { type: 'image/png' })),
    })) as { id: string; url: string; width: number; height: number; originalName: string }

    expect(res.id).toBe(original.id)
    expect(res.url).not.toBe(original.url)
    expect(res).toMatchObject({ width: 640, height: 480, originalName: 'new.png' })

    const row = (await db.query.media.findFirst({ where: eq(media.id, original.id) }))!
    expect(row.storageKey).not.toBe(oldRow.storageKey)
    expect(row.storageKey!.startsWith(`${SITE}/`)).toBe(true)
    expect(r2.store.has(row.storageKey!)).toBe(true)
    expect(r2.store.has(oldRow.storageKey!)).toBe(false)

    const item = (await db.query.contentItems.findFirst({ where: eq(contentItems.id, itemId) }))!
    expect(item.ogImage).toBe(res.url)
    expect(JSON.stringify(item.content)).toContain(res.url)
    expect(JSON.stringify(item.content)).not.toContain(original.url)

    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, original.id), eq(auditLogs.action, 'update')))
    expect(logs).toHaveLength(1)
  })

  it('sanitizes a replacement SVG before storing it', async () => {
    const original = await upload(SITE, 'logo.png')
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script><rect onload="x()" width="10" height="10"/></svg>'
    await replaceHandler(ev(SITE, {
      params: { id: original.id },
      formData: fileForm(new File([svg], 'logo.svg', { type: 'image/svg+xml' })),
    }))
    const row = (await getCurrentTestDb().query.media.findFirst({ where: eq(media.id, original.id) }))!
    const stored = new TextDecoder().decode(r2.store.get(row.storageKey!)!)
    expect(stored).not.toContain('<script')
    expect(stored).not.toContain('onload')
    expect(row.mimeType).toBe('image/svg+xml')
  })

  it('rejects an unsupported file type (415) and leaves the row alone', async () => {
    const original = await upload(SITE)
    await expect(replaceHandler(ev(SITE, {
      params: { id: original.id },
      formData: fileForm(new File(['<html></html>'], 'page.html', { type: 'text/html' })),
    }))).rejects.toMatchObject({ statusCode: 415 })
    const row = (await getCurrentTestDb().query.media.findFirst({ where: eq(media.id, original.id) }))!
    expect(row.url).toBe(original.url)
  })

  it('rejects a request with no file (400)', async () => {
    const original = await upload(SITE)
    await expect(replaceHandler(ev(SITE, { params: { id: original.id }, formData: new FormData() })))
      .rejects.toMatchObject({ statusCode: 400 })
  })

  it("can't replace another site's media (404)", async () => {
    const foreign = await upload(OTHER)
    await expect(replaceHandler(ev(SITE, {
      params: { id: foreign.id },
      formData: fileForm(new File([png(10, 10)], 'x.png', { type: 'image/png' })),
    }))).rejects.toMatchObject({ statusCode: 404 })
  })
})
