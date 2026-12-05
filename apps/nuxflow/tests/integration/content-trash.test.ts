/**
 * The Trash (content-editor audit F1, server/utils/content-trash.ts).
 *
 * Deleting moves an item to the Trash: off the site, its address freed, restorable as a
 * draft for TRASH_DAYS, then deleted for good by the nightly empty-trash task.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { contentDrafts, contentItems, redirects } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const afterWrite = vi.fn().mockResolvedValue(undefined)
vi.mock('../../server/utils/content-after-write', () => ({
  afterContentWrite: (...args: unknown[]) => afterWrite(...args),
}))
vi.mock('../../server/utils/embeddings', () => ({
  upsertContentEmbedding: vi.fn().mockResolvedValue(undefined),
  deleteContentEmbedding: vi.fn().mockResolvedValue(undefined),
}))

const { default: deleteHandler } = await import('../../server/api/v1/content/[id].delete')
const { default: patchHandler } = await import('../../server/api/v1/content/[id].patch')
const { default: getHandler } = await import('../../server/api/v1/content/[id].get')
const { default: listHandler } = await import('../../server/api/v1/content/index.get')
const { default: duplicateHandler } = await import('../../server/api/v1/content/[id]/duplicate.post')
const { emptyExpiredTrash } = await import('../../server/scheduled/empty-trash')
const { contentSlugProblem } = await import('../../server/utils/taxonomy')
const { TRASH_DAYS } = await import('../../server/utils/content-trash')

const SITE = 'site-trash-01'
let editorId: string
let authorId: string
let typeId: string

type Handler = (e: H3Event) => Promise<unknown>

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'trash.localhost' })
  editorId = await seedUser(db, { email: 'editor@trash.test', name: 'Sam Editor' })
  authorId = await seedUser(db, { email: 'author@trash.test', name: 'Ali Author' })
  await seedRole(db, editorId, SITE, 'editor')
  await seedRole(db, authorId, SITE, 'author')
  typeId = await seedContentType(db, SITE, { slug: 'page', name: 'Pages', singularName: 'Page' })
})
afterAll(teardownTestDb)

function ev(userId: string, opts: { params?: Record<string, string>, body?: unknown, query?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: userId, name: 'Someone', email: `${userId}@trash.test` } },
    ...opts,
  }) as unknown as H3Event
}
const trash = (id: string, userId = editorId) => (deleteHandler as Handler)(ev(userId, { params: { id } }))
const restore = (id: string, userId = editorId) =>
  (patchHandler as Handler)(ev(userId, { params: { id }, body: { restore: true } })) as Promise<{ status: string, slug: string, slugChanged: boolean }>
const row = (id: string) => getCurrentTestDb().query.contentItems.findFirst({ where: eq(contentItems.id, id) })
const page = (slug: string, extra: Record<string, unknown> = {}) =>
  seedContentItem(getCurrentTestDb(), SITE, typeId, { authorId: editorId, slug, title: slug, status: 'published', visibility: 'public', ...extra })

describe('moving to the Trash', () => {
  it('takes the item off the site, frees its address and drops its preview link and working copy', async () => {
    const db = getCurrentTestDb()
    const id = await page('trash-me', { previewToken: 'tok', previewTokenExpiresAt: '2099-01-01T00:00:00.000Z' })
    await db.insert(contentDrafts).values({ itemId: id, siteId: SITE, authorId: editorId, data: { title: 'half done' }, baseVersion: 1, version: 1 })

    expect(await trash(id)).toMatchObject({ trashed: true, ids: [id], days: TRASH_DAYS })

    const after = await row(id)
    expect(after).toMatchObject({ status: 'trashed', trashedSlug: 'trash-me', previewToken: null })
    expect(after!.slug).not.toBe('trash-me')
    expect(after!.trashedAt).toBeTruthy()
    expect(await db.query.contentDrafts.findFirst({ where: eq(contentDrafts.itemId, id) })).toBeUndefined()
    expect(await contentSlugProblem(db, SITE, 'trash-me')).toBeNull()
    expect(afterWrite).toHaveBeenCalledWith(expect.anything(), expect.anything(), SITE, expect.objectContaining({ status: 'published' }), expect.objectContaining({ status: 'trashed' }), expect.anything())
  })

  it('takes an original\'s translations with it, and brings them back with it', async () => {
    const original = await page('trash-original')
    const es = await page('trash-original-es', { locale: 'es', sourceItemId: original })
    await trash(original)
    expect((await row(es))!.status).toBe('trashed')

    // A translation on its own can't come back while its original is in the Trash.
    await expect(restore(es)).rejects.toMatchObject({ statusCode: 409 })

    await restore(original)
    expect(await row(es)).toMatchObject({ status: 'draft', slug: 'trash-original-es' })
  })

  it('leaves trashed items out of the list, except in the Trash view', async () => {
    const id = await page('trash-listed')
    await trash(id)
    type List = { items: { id: string }[] }
    const all = await (listHandler as Handler)(ev(editorId, { query: { type: 'page', limit: '200' } })) as List
    expect(all.items.map(i => i.id)).not.toContain(id)
    const bin = await (listHandler as Handler)(ev(editorId, { query: { type: 'page', status: 'trashed', limit: '200' } })) as List
    expect(bin.items.map(i => i.id)).toContain(id)
  })

  it('refuses the homepage', async () => {
    const home = await page('home')
    await expect(trash(home)).rejects.toMatchObject({ statusCode: 409 })
  })

  it('is an editor\'s action, as deleting was', async () => {
    const id = await page('trash-author-try')
    await expect(trash(id, authorId)).rejects.toMatchObject({ statusCode: 403 })
  })
})

describe('an item in the Trash', () => {
  it('can\'t be edited, duplicated or changed until it\'s restored', async () => {
    const id = await page('trash-locked')
    await trash(id)

    const got = await (getHandler as Handler)(ev(editorId, { params: { id } })) as { canEdit: boolean, canRestore: boolean }
    expect(got).toMatchObject({ canEdit: false, canRestore: true })
    await expect((patchHandler as Handler)(ev(editorId, { params: { id }, body: { title: 'Sneaky' } })))
      .rejects.toMatchObject({ statusCode: 409, data: { code: 'trashed' } })
    await expect((duplicateHandler as Handler)(ev(editorId, { params: { id } })))
      .rejects.toMatchObject({ statusCode: 409, data: { code: 'trashed' } })
    // Restoring is editor+.
    await expect(restore(id, authorId)).rejects.toMatchObject({ statusCode: 403 })
  })

  it('comes back as a draft at its old address', async () => {
    const id = await page('trash-restore')
    await trash(id)
    expect(await restore(id)).toMatchObject({ status: 'draft', slug: 'trash-restore', slugChanged: false })
    expect(await row(id)).toMatchObject({ status: 'draft', slug: 'trash-restore', trashedAt: null, trashedSlug: null })
  })

  it('gets a free address when its old one was taken meanwhile', async () => {
    const id = await page('trash-taken')
    await trash(id)
    await page('trash-taken')
    const res = await restore(id)
    expect(res.slugChanged).toBe(true)
    expect(res.slug).not.toBe('trash-taken')
    expect((await row(id))!.slug).toBe(res.slug)
  })

  it('is deleted for good when deleted again, or with ?permanent=1 straight away', async () => {
    const a = await page('trash-twice')
    await trash(a)
    expect(await trash(a)).toMatchObject({ deleted: true })
    expect(await row(a)).toBeUndefined()

    const b = await page('trash-permanent')
    expect(await (deleteHandler as Handler)(ev(editorId, { params: { id: b }, query: { permanent: '1' } }))).toMatchObject({ deleted: true })
    expect(await row(b)).toBeUndefined()
  })
})

describe("what a live page's address does once it's in the Trash", () => {
  const rules = async () => (await getCurrentTestDb().query.redirects.findMany({ where: eq(redirects.siteId, SITE) }))
    .map(r => ({ from: r.from, to: r.to, statusCode: r.statusCode }))
  const trashWith = (id: string, query: Record<string, string>) => (deleteHandler as Handler)(ev(editorId, { params: { id }, query })) as Promise<{ redirected: string[] }>

  it("sends the address and its translations' addresses to another page with a 301", async () => {
    const id = await page('old-offer')
    await page('old-offer-es', { locale: 'es', sourceItemId: id })
    const res = await trashWith(id, { redirect: '/offers' })
    expect(res.redirected.sort()).toEqual(['/es/old-offer', '/old-offer'])
    expect(await rules()).toEqual(expect.arrayContaining([
      { from: '/old-offer', to: '/offers', statusCode: 301 },
      { from: '/es/old-offer', to: '/offers', statusCode: 301 },
    ]))
  })

  it('answers 410 Gone when asked, and does nothing for a page that was never live', async () => {
    const live = await page('gone-for-good')
    expect((await trashWith(live, { gone: '1' })).redirected).toEqual(['/gone-for-good'])
    expect(await rules()).toContainEqual({ from: '/gone-for-good', to: '', statusCode: 410 })

    const draft = await page('never-live', { status: 'draft' })
    expect((await trashWith(draft, { redirect: '/offers' })).redirected).toEqual([])
    expect((await rules()).some(r => r.from === '/never-live')).toBe(false)
  })

  it('refuses a redirect that leaves the site oddly, or both choices at once', async () => {
    const id = await page('bad-target')
    await expect(trashWith(id, { redirect: '//evil.test/x' })).rejects.toMatchObject({ statusCode: 422 })
    await expect(trashWith(id, { redirect: 'javascript:alert(1)' })).rejects.toMatchObject({ statusCode: 422 })
    await expect(trashWith(id, { redirect: '/x', gone: '1' })).rejects.toMatchObject({ statusCode: 422 })
    expect((await row(id))!.status).toBe('published')
  })

  it('takes the rule away again when the page is restored, so its address is its own', async () => {
    const id = await page('comes-back')
    await trashWith(id, { redirect: '/elsewhere' })
    expect((await rules()).some(r => r.from === '/comes-back')).toBe(true)
    await restore(id)
    expect((await rules()).some(r => r.from === '/comes-back')).toBe(false)
  })
})

describe('the nightly empty-trash task', () => {
  it(`deletes what has been in the Trash over ${TRASH_DAYS} days, and keeps the rest`, async () => {
    const db = getCurrentTestDb()
    const old = await page('trash-old')
    const recent = await page('trash-recent')
    await trash(old)
    await trash(recent)
    await db.update(contentItems).set({ trashedAt: new Date(Date.now() - (TRASH_DAYS + 1) * 86_400_000).toISOString() }).where(eq(contentItems.id, old))

    const res = await emptyExpiredTrash()
    expect(res.deleted).toBeGreaterThanOrEqual(1)
    expect(await row(old)).toBeUndefined()
    expect((await row(recent))!.status).toBe('trashed')
  })
})
