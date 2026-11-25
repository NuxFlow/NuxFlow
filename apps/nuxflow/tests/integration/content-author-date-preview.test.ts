import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'
import { contentItems } from '@nuxflow/db/schema'
import { eq } from 'drizzle-orm'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
vi.mock('../../server/utils/edge-cache', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  purgeContentCache: vi.fn().mockResolvedValue(undefined),
  withEdgeCache: (_e: unknown, _ttl: number, build: () => unknown) => build(),
}))
vi.mock('../../server/utils/cf-env', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  waitUntil: (_e: unknown, p: Promise<unknown>) => p,
}))
vi.mock('../../server/utils/embeddings', () => ({
  upsertContentEmbedding: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../../server/utils/analytics', () => ({ trackPageView: vi.fn() }))

const { default: getItem } = await import('../../server/api/v1/content/[id].get')
const { default: patchItem } = await import('../../server/api/v1/content/[id].patch')
const { default: previewLink } = await import('../../server/api/v1/content/[id]/preview-link.post')
const { default: previewRedirect } = await import('../../server/api/preview/[token].get')

const SITE = 'site-author-date-01'
const OTHER_SITE = 'site-author-date-02'

let editorId: string
let authorId: string
let viewerId: string
let outsiderId: string
let postTypeId: string
let postId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()

  await seedSite(db, { id: SITE, domain: 'edit.localhost', locale: 'en' })
  await seedSite(db, { id: OTHER_SITE, domain: 'other.localhost', locale: 'en' })

  editorId = await seedUser(db, { email: 'editor@edit.test', name: 'Editor One' })
  authorId = await seedUser(db, { email: 'author@edit.test', name: 'Author Two' })
  viewerId = await seedUser(db, { email: 'viewer@edit.test', name: 'Viewer Three' })
  outsiderId = await seedUser(db, { email: 'outsider@edit.test', name: 'Outsider' })

  await seedRole(db, editorId, SITE, 'editor')
  await seedRole(db, authorId, SITE, 'author')
  await seedRole(db, viewerId, SITE, 'viewer')
  await seedRole(db, outsiderId, OTHER_SITE, 'editor')

  postTypeId = await seedContentType(db, SITE, { slug: 'post', name: 'Posts', singularName: 'Post' })
  postId = await seedContentItem(db, SITE, postTypeId, {
    slug: 'hello-world',
    title: 'Hello World',
    authorId,
    status: 'draft',
    publishedAt: null,
  })
})

afterAll(teardownTestDb)

type Handler = (e: H3Event) => Promise<unknown>

function asUser(userId: string, opts: { params?: Record<string, string>; body?: unknown } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: userId, name: 'User', email: `${userId}@edit.test` } },
    params: opts.params,
    body: opts.body,
  }) as unknown as H3Event
}

describe('author reassignment & publish date backdating', () => {
  it('lets an editor reassign authorId to another site staff member and backdate publishedAt', async () => {
    const backdate = '2024-03-15T10:30:00.000Z'
    await (patchItem as Handler)(asUser(editorId, {
      params: { id: postId },
      body: { authorId: editorId, status: 'published', publishedAt: backdate },
    }))

    const row = await getCurrentTestDb().query.contentItems.findFirst({ where: eq(contentItems.id, postId) })
    expect(row?.authorId).toBe(editorId)
    expect(row?.publishedAt).toBe(backdate)
  })

  it('refuses author reassignment by a plain author or to a non-staff user', async () => {
    const draftId = await seedContentItem(getCurrentTestDb(), SITE, postTypeId, { slug: 'own-draft', authorId, status: 'draft' })
    await expect((patchItem as Handler)(asUser(authorId, {
      params: { id: draftId },
      body: { authorId: editorId },
    }))).rejects.toMatchObject({ statusCode: 403 })

    await expect((patchItem as Handler)(asUser(editorId, {
      params: { id: draftId },
      body: { authorId: outsiderId },
    }))).rejects.toMatchObject({ statusCode: 422 })

    await expect((patchItem as Handler)(asUser(editorId, {
      params: { id: draftId },
      body: { authorId: viewerId },
    }))).rejects.toMatchObject({ statusCode: 422 })
  })

  it('returns authors list to editors and hides previewToken from viewers', async () => {
    await (previewLink as Handler)(asUser(editorId, { params: { id: postId } }))

    const editorView = await (getItem as Handler)(asUser(editorId, { params: { id: postId } })) as Record<string, unknown>
    expect(typeof editorView.previewToken).toBe('string')
    expect(Array.isArray(editorView.authors)).toBe(true)
    const authorIds = (editorView.authors as { id: string }[]).map(a => a.id)
    expect(authorIds).toContain(editorId)
    expect(authorIds).toContain(authorId)
    expect(authorIds).not.toContain(viewerId)
    expect(authorIds).not.toContain(outsiderId)

    const viewerView = await (getItem as Handler)(asUser(viewerId, { params: { id: postId } })) as Record<string, unknown>
    expect(viewerView).not.toHaveProperty('previewToken')
    expect(viewerView).not.toHaveProperty('previewTokenExpiresAt')
    expect(viewerView).not.toHaveProperty('authors')
  })

  it('redirects a translation preview link to /{locale}/{sourceSlug}', async () => {
    const db = getCurrentTestDb()
    const translationId = await seedContentItem(db, SITE, postTypeId, {
      slug: 'hola-mundo',
      title: 'Hola Mundo',
      locale: 'es',
      sourceItemId: postId,
      status: 'draft',
    })
    const { url } = await (previewLink as Handler)(asUser(editorId, { params: { id: translationId } })) as { url: string }
    const token = url.split('/').pop()!

    const event = createMockEvent({
      siteId: SITE,
      params: { token },
    })
    await (previewRedirect as Handler)(event as unknown as H3Event)
    expect(event._redirect).toEqual({ url: '/es/hello-world', code: 302 })
  })
})
