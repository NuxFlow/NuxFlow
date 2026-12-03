/**
 * Integration tests for the media library read/delete/folder routes:
 *   GET    /api/v1/media, /api/v1/media/:id
 *   DELETE /api/v1/media/:id
 *   GET    /api/v1/media/folders, POST /api/v1/media/folders
 *   GET    /api/v1/media/storage-status, /api/v1/media/video/configured
 *
 * Behaviour under test:
 *  - Reads require site membership; writes require editor.
 *  - Every lookup is site-scoped (no reading or deleting another tenant's files).
 *  - DELETE removes from the storage provider *before* the DB row, and keeps the
 *    row (502) if the provider delete fails — so a file is never orphaned in storage.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type * as MediaProviders from '../../server/utils/media-providers/index'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedMedia, seedMediaFolder, seedSetting, seedContentType, seedContentItem } from '../helpers/seed'
import { media, auditLogs, mediaFolders } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { mockProvider } = vi.hoisted(() => ({
  mockProvider: { name: 'r2', delete: vi.fn(), upload: vi.fn(), getUrl: vi.fn() },
}))
vi.mock('../../server/utils/media-providers/index', async (importOriginal) => {
  const actual = await importOriginal<typeof MediaProviders>()
  // name 'none' = the site has no file storage.
  const find = async () => (mockProvider.name === 'none' ? null : mockProvider)
  return {
    ...actual,
    findMediaProvider: vi.fn(find),
    hasMediaStorage: vi.fn(async () => (await find()) !== null),
    getActiveProvider: vi.fn(async () => (await find()) ?? actual.storageRequiredError()),
    // Deleting acts on the provider the row was stored with.
    findStoredMediaProvider: vi.fn(async (_event: unknown, name: string) => (mockProvider.name === name ? mockProvider : null)),
  }
})

const { default: listHandler } = await import('../../server/api/v1/media/index.get')
const { default: getHandler } = await import('../../server/api/v1/media/[id].get')
const { default: deleteHandler } = await import('../../server/api/v1/media/[id].delete')
const { default: foldersListHandler } = await import('../../server/api/v1/media/folders/index.get')
const { default: foldersCreateHandler } = await import('../../server/api/v1/media/folders/index.post')
const { default: folderDeleteHandler } = await import('../../server/api/v1/media/folders/[id].delete')
const { default: storageStatusHandler } = await import('../../server/api/v1/media/storage-status.get')
const { default: videoConfiguredHandler } = await import('../../server/api/v1/media/video/configured.get')

type Handler = (e: H3Event) => Promise<unknown>

const SITE = 'site-media-lib-01'
const OTHER = 'site-media-lib-02'
let editorId: string
let authorId: string
let viewerId: string
let strangerId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'ml.localhost' })
  await seedSite(db, { id: OTHER, domain: 'ml2.localhost' })
  editorId = await seedUser(db, { email: 'editor@ml.test' })
  authorId = await seedUser(db, { email: 'author@ml.test' })
  viewerId = await seedUser(db, { email: 'viewer@ml.test' })
  strangerId = await seedUser(db, { email: 'stranger@ml.test' })
  await seedRole(db, editorId, SITE, 'editor')
  await seedRole(db, authorId, SITE, 'author')
  await seedRole(db, viewerId, SITE, 'viewer')
})

afterAll(teardownTestDb)
beforeEach(() => {
  mockProvider.delete.mockReset().mockResolvedValue(undefined)
  mockProvider.name = 'r2'
})

function ev(userId: string, opts: { siteId?: string; body?: unknown; params?: Record<string, string>; query?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: opts.siteId ?? SITE,
    session: { user: { id: userId, name: 'U', email: 'u@example.com' } },
    body: opts.body,
    params: opts.params,
    query: opts.query,
  }) as unknown as H3Event
}

describe('GET /api/v1/media', () => {
  let folderId: string

  beforeAll(async () => {
    const db = getCurrentTestDb()
    folderId = await seedMediaFolder(db, SITE, { name: 'Photos' })
    await seedMedia(db, SITE, { folderId, originalName: 'in-folder.jpg' })
    await seedMedia(db, SITE, { originalName: 'loose.jpg' })
    await seedMedia(db, OTHER, { originalName: 'foreign.jpg' })
  })

  it('rejects a user with no role on this site', async () => {
    await expect((listHandler as Handler)(ev(strangerId))).rejects.toMatchObject({ statusCode: 403 })
  })

  it('lists only this site\'s files', async () => {
    const res = await (listHandler as Handler)(ev(viewerId)) as { files: { originalName: string }[]; total: number }
    const names = res.files.map(f => f.originalName)
    expect(names).toEqual(expect.arrayContaining(['in-folder.jpg', 'loose.jpg']))
    expect(names).not.toContain('foreign.jpg')
    expect(res.total).toBe(res.files.length)
  })

  it('filters by folder, and by "no folder" via folderId=null', async () => {
    const inFolder = await (listHandler as Handler)(ev(viewerId, { query: { folderId } })) as { files: { originalName: string }[] }
    expect(inFolder.files.map(f => f.originalName)).toEqual(['in-folder.jpg'])

    const loose = await (listHandler as Handler)(ev(viewerId, { query: { folderId: 'null' } })) as { files: { originalName: string }[] }
    expect(loose.files.map(f => f.originalName)).toContain('loose.jpg')
    expect(loose.files.map(f => f.originalName)).not.toContain('in-folder.jpg')
  })

  it('sorts by file name for sort=name (camera order when adding a shoot to a gallery)', async () => {
    const db = getCurrentTestDb()
    const shoot = await seedMediaFolder(db, SITE, { name: 'Wedding' })
    for (const name of ['DSC_0003.jpg', 'DSC_0001.jpg', 'DSC_0002.jpg']) await seedMedia(db, SITE, { folderId: shoot, originalName: name })

    const byName = await (listHandler as Handler)(ev(viewerId, { query: { folderId: shoot, sort: 'name' } })) as { files: { originalName: string }[] }
    expect(byName.files.map(f => f.originalName)).toEqual(['DSC_0001.jpg', 'DSC_0002.jpg', 'DSC_0003.jpg'])
  })

  it('paginates', async () => {
    const res = await (listHandler as Handler)(ev(viewerId, { query: { limit: '1', page: '2' } })) as { files: unknown[]; page: number; limit: number; total: number }
    expect(res.files).toHaveLength(1)
    expect(res.page).toBe(2)
    expect(res.limit).toBe(1)
    expect(res.total).toBeGreaterThanOrEqual(2)
  })
})

describe('GET /api/v1/media/:id', () => {
  it('returns a file on this site and 404s for another site\'s file', async () => {
    const db = getCurrentTestDb()
    const mine = await seedMedia(db, SITE)
    const theirs = await seedMedia(db, OTHER)
    expect(await (getHandler as Handler)(ev(viewerId, { params: { id: mine } }))).toMatchObject({ id: mine })
    await expect((getHandler as Handler)(ev(viewerId, { params: { id: theirs } }))).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('DELETE /api/v1/media/:id', () => {
  it('lists where a file is used, and refuses to delete it in use unless confirmed', async () => {
    const db = getCurrentTestDb()
    const key = `${SITE}/01JUSEDINPAGE0000000000000.jpg`
    const id = await seedMedia(db, SITE, { storageKey: key, storageProvider: 'r2', url: `/_nuxflow/media/${key}` })
    const typeId = await seedContentType(db, SITE, { slug: 'usage-page', name: 'Page', singularName: 'Page' })
    const pageId = await seedContentItem(db, SITE, typeId, { slug: 'uses-it', title: 'Uses it', ogImage: `/_nuxflow/media/${key}` })
    await seedSetting(db, SITE, 'theme.logo_url', `/_nuxflow/media/${key}`)

    const full = await (getHandler as Handler)(ev(editorId, { params: { id } })) as { usage: { items: { id: string }[]; settings: string[] } }
    expect(full.usage.items.map(i => i.id)).toContain(pageId)
    expect(full.usage.settings).toContain('theme.logo_url')

    await expect((deleteHandler as Handler)(ev(editorId, { params: { id } }))).rejects.toMatchObject({ statusCode: 409, data: { code: 'in_use' } })
    expect(await db.query.media.findFirst({ where: eq(media.id, id) })).toBeDefined()

    await (deleteHandler as Handler)(ev(editorId, { params: { id }, query: { force: '1' } }))
    expect(await db.query.media.findFirst({ where: eq(media.id, id) })).toBeUndefined()
  })

  it('forbids an author', async () => {
    const db = getCurrentTestDb()
    const id = await seedMedia(db, SITE)
    await expect((deleteHandler as Handler)(ev(authorId, { params: { id } }))).rejects.toMatchObject({ statusCode: 403 })
    expect(mockProvider.delete).not.toHaveBeenCalled()
  })

  it('deletes from storage, then the row, and audits', async () => {
    const db = getCurrentTestDb()
    const id = await seedMedia(db, SITE, { storageKey: `${SITE}/abc.jpg`, storageProvider: 'r2' })
    const event = ev(editorId, { params: { id } })
    await (deleteHandler as Handler)(event)

    expect(mockProvider.delete).toHaveBeenCalledWith(`${SITE}/abc.jpg`)
    expect((event as unknown as { _status: number })._status).toBe(204)
    expect(await db.query.media.findFirst({ where: eq(media.id, id) })).toBeUndefined()
    const log = await db.query.auditLogs.findFirst({ where: and(eq(auditLogs.resource, 'media'), eq(auditLogs.resourceId, id)) })
    expect(log?.before).toMatchObject({ storageKey: `${SITE}/abc.jpg` })
  })

  it('keeps the DB row and returns 502 when the storage delete fails', async () => {
    const db = getCurrentTestDb()
    const id = await seedMedia(db, SITE, { storageKey: `${SITE}/fail.jpg`, storageProvider: 'r2' })
    mockProvider.delete.mockRejectedValueOnce(new Error('R2 unavailable'))
    await expect((deleteHandler as Handler)(ev(editorId, { params: { id } }))).rejects.toMatchObject({ statusCode: 502 })
    expect(await db.query.media.findFirst({ where: eq(media.id, id) })).toBeDefined()
  })

  it('never forwards a key outside this site\'s prefix to storage (e.g. a row from a crafted backup)', async () => {
    const db = getCurrentTestDb()
    // The row belongs to this site, but names another tenant's object in the shared bucket.
    const id = await seedMedia(db, SITE, { storageKey: `${OTHER}/their-photo.jpg`, storageProvider: 'r2' })
    await (deleteHandler as Handler)(ev(editorId, { params: { id } }))
    expect(mockProvider.delete).not.toHaveBeenCalled()
    expect(await db.query.media.findFirst({ where: eq(media.id, id) })).toBeUndefined()
  })

  it('removes only the row for a file stored on a provider the site no longer uses', async () => {
    const db = getCurrentTestDb()
    const id = await seedMedia(db, SITE, { storageKey: `${SITE}/old.jpg`, storageProvider: 'cloudflare' })
    await (deleteHandler as Handler)(ev(editorId, { params: { id } }))
    expect(mockProvider.delete).not.toHaveBeenCalled()
    const log = await db.query.auditLogs.findFirst({ where: and(eq(auditLogs.resource, 'media'), eq(auditLogs.resourceId, id)) })
    expect(log?.before).toMatchObject({ orphanedOn: 'cloudflare' })
  })

  it('404s for another site\'s file without touching storage', async () => {
    const db = getCurrentTestDb()
    const theirs = await seedMedia(db, OTHER)
    await expect((deleteHandler as Handler)(ev(editorId, { params: { id: theirs } }))).rejects.toMatchObject({ statusCode: 404 })
    expect(mockProvider.delete).not.toHaveBeenCalled()
    expect(await db.query.media.findFirst({ where: eq(media.id, theirs) })).toBeDefined()
  })
})

describe('media folders', () => {
  it('creates a folder (editor+) with a trimmed name', async () => {
    const event = ev(editorId, { body: { name: '  Brand assets  ' } })
    const res = await (foldersCreateHandler as Handler)(event) as { id: string; name: string }
    expect(res.name).toBe('Brand assets')
    expect((event as unknown as { _status: number })._status).toBe(201)
    const db = getCurrentTestDb()
    const row = await db.query.mediaFolders.findFirst({ where: eq(mediaFolders.id, res.id) })
    expect(row?.siteId).toBe(SITE)
  })

  it('forbids an author creating folders and rejects an empty name', async () => {
    await expect((foldersCreateHandler as Handler)(ev(authorId, { body: { name: 'x' } }))).rejects.toMatchObject({ statusCode: 403 })
    await expect((foldersCreateHandler as Handler)(ev(editorId, { body: { name: '   ' } }))).rejects.toMatchObject({ statusCode: 422 })
  })

  it('nests, renames and moves folders, refusing loops and duplicate names', async () => {
    const create = (body: Record<string, unknown>) => (foldersCreateHandler as Handler)(ev(editorId, { body })) as Promise<{ id: string; parentId: string | null }>
    const clients = await create({ name: 'Clients' })
    const smith = await create({ name: 'Smith wedding', parentId: clients.id })
    expect(smith.parentId).toBe(clients.id)
    // Same name, same place: refused (any case). Same name elsewhere is fine.
    await expect(create({ name: 'smith WEDDING', parentId: clients.id })).rejects.toMatchObject({ statusCode: 409 })
    await create({ name: 'Smith wedding' })
    // Rename and move up to the top.
    await (foldersCreateHandler as Handler)(ev(editorId, { body: { action: 'update', id: smith.id, name: 'Smiths', parentId: null } }))
    const row = await getCurrentTestDb().query.mediaFolders.findFirst({ where: eq(mediaFolders.id, smith.id) })
    expect(row).toMatchObject({ name: 'Smiths', parentId: null })
    // A folder can't go inside itself or one of its own.
    await (foldersCreateHandler as Handler)(ev(editorId, { body: { action: 'update', id: smith.id, parentId: clients.id } }))
    await expect((foldersCreateHandler as Handler)(ev(editorId, { body: { action: 'update', id: clients.id, parentId: smith.id } })))
      .rejects.toMatchObject({ statusCode: 422 })
    await expect((foldersCreateHandler as Handler)(ev(editorId, { body: { action: 'update', id: clients.id, parentId: clients.id } })))
      .rejects.toMatchObject({ statusCode: 422 })
    // Another site's folder is no parent here.
    const foreign = await seedMediaFolder(getCurrentTestDb(), OTHER, { name: 'Theirs' })
    await expect(create({ name: 'Sneaky', parentId: foreign })).rejects.toMatchObject({ statusCode: 422 })
  })

  it("moves a deleted folder's files and folders up into its own parent", async () => {
    const db = getCurrentTestDb()
    const top = await seedMediaFolder(db, SITE, { name: 'Top' })
    const middle = await seedMediaFolder(db, SITE, { name: 'Middle', parentId: top })
    const bottom = await seedMediaFolder(db, SITE, { name: 'Bottom', parentId: middle })
    const fileId = await seedMedia(db, SITE, { folderId: middle, originalName: 'middle.jpg' })
    await (folderDeleteHandler as Handler)(ev(editorId, { params: { id: middle } }))
    expect((await db.query.mediaFolders.findFirst({ where: eq(mediaFolders.id, bottom) }))?.parentId).toBe(top)
    expect((await db.query.media.findFirst({ where: eq(media.id, fileId) }))?.folderId).toBe(top)
  })

  it('lists this site\'s folders sorted by name with per-folder and unfoldered file counts', async () => {
    const db = getCurrentTestDb()
    const zeta = await seedMediaFolder(db, SITE, { name: 'Zeta' })
    await seedMedia(db, SITE, { folderId: zeta })
    await seedMedia(db, SITE, { folderId: zeta })
    await seedMediaFolder(db, OTHER, { name: 'Foreign' })

    const res = await (foldersListHandler as Handler)(ev(viewerId)) as { folders: { name: string; fileCount: number }[]; unfolderedCount: number }
    const names = res.folders.map(f => f.name)
    expect(names).toEqual([...names].sort())
    expect(names).not.toContain('Foreign')
    expect(res.folders.find(f => f.name === 'Zeta')?.fileCount).toBe(2)
    expect(res.unfolderedCount).toBeGreaterThan(0)
  })
})

describe('GET /api/v1/media/storage-status', () => {
  it('reports the active provider and whether the site has file storage at all', async () => {
    expect(await (storageStatusHandler as Handler)(ev(viewerId))).toEqual({ provider: 'r2', hasStorage: true, servedByWorker: false })
    mockProvider.name = 'none'
    expect(await (storageStatusHandler as Handler)(ev(viewerId))).toEqual({ provider: null, hasStorage: false, servedByWorker: false })
    mockProvider.name = 'r2'
  })
})

describe('GET /api/v1/media/video/configured', () => {
  it('requires author+', async () => {
    await expect((videoConfiguredHandler as Handler)(ev(viewerId))).rejects.toMatchObject({ statusCode: 403 })
  })

  it('is true only when both account id and stream token are set', async () => {
    expect(await (videoConfiguredHandler as Handler)(ev(authorId))).toMatchObject({ configured: false })
    const db = getCurrentTestDb()
    await seedSetting(db, SITE, 'cloudflare.account_id', 'acct123')
    expect(await (videoConfiguredHandler as Handler)(ev(authorId))).toMatchObject({ configured: false })
  })
})
