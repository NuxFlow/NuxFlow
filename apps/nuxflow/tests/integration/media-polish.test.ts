import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { contentItems, media } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedContentItem, seedContentType, seedMedia, seedRole, seedSite, seedUser } from '../helpers/seed'
import getMediaHandler from '../../server/api/v1/media/[id].get'
import patchMediaHandler from '../../server/api/v1/media/[id].patch'
import { normalizeR2BaseUrl, rewriteR2PublicUrl } from '../../server/utils/media-references'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const SITE = 'site-media-polish-01'
const OTHER_SITE = 'site-media-polish-02'
let authorId: string
let mediaId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()

  await seedSite(db, { id: SITE, domain: 'media-polish.localhost' })
  await seedSite(db, { id: OTHER_SITE, domain: 'media-polish-other.localhost' })

  authorId = await seedUser(db, { name: 'Ada Lovelace', email: 'ada@media-polish.test' })
  await seedRole(db, authorId, SITE, 'author')

  mediaId = await seedMedia(db, SITE, {
    uploadedBy: authorId,
    originalName: 'original-photo.jpg',
    storageProvider: 'r2',
    storageKey: `${SITE}/file-abc.jpg`,
    url: `/_nuxflow/media/${SITE}/file-abc.jpg`,
  })
})

afterAll(teardownTestDb)

type HandlerFn = (e: H3Event) => Promise<unknown>

function mkEvent(opts: { siteId?: string; params?: Record<string, string>; body?: unknown } = {}) {
  return createMockEvent({
    siteId: opts.siteId ?? SITE,
    session: { user: { id: authorId, name: 'Ada Lovelace', email: 'ada@media-polish.test' } },
    params: opts.params,
    body: opts.body,
  }) as unknown as H3Event
}

describe('Media detail panel extras', () => {
  it('returns uploader details on GET /api/v1/media/:id', async () => {
    const res = await (getMediaHandler as HandlerFn)(mkEvent({ params: { id: mediaId } })) as {
      id: string
      uploader: { id: string; name: string | null; email: string } | null
    }
    expect(res.id).toBe(mediaId)
    expect(res.uploader).toEqual({
      id: authorId,
      name: 'Ada Lovelace',
      email: 'ada@media-polish.test',
    })
  })

  it('omits another uploader email for non-admin callers while including it for admins', async () => {
    const db = getCurrentTestDb()
    const secondAuthorId = await seedUser(db, { name: 'Grace Hopper', email: 'grace@media-polish.test' })
    const adminId = await seedUser(db, { name: 'Admin User', email: 'admin@media-polish.test' })
    await seedRole(db, secondAuthorId, SITE, 'author')
    await seedRole(db, adminId, SITE, 'admin')

    const otherAuthorEv = createMockEvent({
      siteId: SITE,
      session: { user: { id: secondAuthorId, name: 'Grace Hopper', email: 'grace@media-polish.test' } },
      params: { id: mediaId },
    }) as unknown as H3Event
    const resAsAuthor = await (getMediaHandler as HandlerFn)(otherAuthorEv) as { uploader: Record<string, unknown> }
    expect(resAsAuthor.uploader).toEqual({ id: authorId, name: 'Ada Lovelace' })

    const adminEv = createMockEvent({
      siteId: SITE,
      session: { user: { id: adminId, name: 'Admin User', email: 'admin@media-polish.test' } },
      params: { id: mediaId },
    }) as unknown as H3Event
    const resAsAdmin = await (getMediaHandler as HandlerFn)(adminEv) as { uploader: Record<string, unknown> }
    expect(resAsAdmin.uploader).toEqual({ id: authorId, name: 'Ada Lovelace', email: 'ada@media-polish.test' })
  })

  it('updates originalName on PATCH /api/v1/media/:id', async () => {
    await (patchMediaHandler as HandlerFn)(mkEvent({
      params: { id: mediaId },
      body: { originalName: 'renamed-photo.jpg' },
    }))
    const db = getCurrentTestDb()
    const [row] = await db.select({ originalName: media.originalName }).from(media).where(eq(media.id, mediaId))
    expect(row?.originalName).toBe('renamed-photo.jpg')
  })
})

describe('rewriteR2PublicUrl', () => {
  it('normalizes empty and trailing-slash R2 base URLs', () => {
    expect(normalizeR2BaseUrl('')).toBe('/_nuxflow/media')
    expect(normalizeR2BaseUrl(null)).toBe('/_nuxflow/media')
    expect(normalizeR2BaseUrl('https://cdn.example.com///')).toBe('https://cdn.example.com')
  })

  it('rewrites R2 media rows and content references for the site without touching other sites', async () => {
    const db = getCurrentTestDb()
    const typeId = await seedContentType(db, SITE)
    const itemId = await seedContentItem(db, SITE, typeId, {
      slug: 'r2-rewrite-post',
      status: 'published',
      ogImage: `/_nuxflow/media/${SITE}/file-abc.jpg`,
      content: {
        type: 'doc',
        content: [{ type: 'image', attrs: { src: `/_nuxflow/media/${SITE}/file-abc.jpg` } }],
      },
    })
    const otherMediaId = await seedMedia(db, OTHER_SITE, {
      storageProvider: 'r2',
      storageKey: `${OTHER_SITE}/other.jpg`,
      url: `/_nuxflow/media/${OTHER_SITE}/other.jpg`,
    })

    const res = await rewriteR2PublicUrl(mkEvent(), SITE, '', 'https://media.example.com/')
    expect(res.updatedMedia).toBe(1)
    expect(res.updatedPages).toBe(1)
    expect(res.complete).toBe(true)

    const [updatedMedia] = await db.select({ url: media.url }).from(media).where(eq(media.id, mediaId))
    expect(updatedMedia?.url).toBe(`https://media.example.com/${SITE}/file-abc.jpg`)

    const [updatedItem] = await db.select({ ogImage: contentItems.ogImage, content: contentItems.content })
      .from(contentItems)
      .where(eq(contentItems.id, itemId))
    expect(updatedItem?.ogImage).toBe(`https://media.example.com/${SITE}/file-abc.jpg`)
    expect(JSON.stringify(updatedItem?.content)).toContain(`https://media.example.com/${SITE}/file-abc.jpg`)

    const [untouchedOther] = await db.select({ url: media.url }).from(media).where(eq(media.id, otherMediaId))
    expect(untouchedOther?.url).toBe(`/_nuxflow/media/${OTHER_SITE}/other.jpg`)
  })
})
