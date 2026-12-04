/**
 * Team notes on content (content-editor audit F13, server/utils/content-internal-note.ts):
 * one shared note per item, editor only, saved without bumping the item's version.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { contentItems } from '@nuxflow/db/schema'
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

const { default: patchHandler } = await import('../../server/api/v1/content/[id].patch')
const { default: getHandler } = await import('../../server/api/v1/content/[id].get')
const { default: publicPage } = await import('../../server/api/public/pages/[...slug].get')
const { duplicateContentItem } = await import('../../server/utils/content-duplicate')

const SITE = 'site-note-01'
let editorId: string
let authorId: string
let viewerId: string
let typeId: string
type Handler = (e: H3Event) => Promise<unknown>
type Note = { text: string; byName: string | null; at: string } | null

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'note.localhost' })
  editorId = await seedUser(db, { email: 'editor@note.test', name: 'Sam Editor' })
  authorId = await seedUser(db, { email: 'author@note.test', name: 'Ali Author' })
  viewerId = await seedUser(db, { email: 'viewer@note.test', name: 'Val Viewer' })
  await seedRole(db, editorId, SITE, 'editor')
  await seedRole(db, authorId, SITE, 'author')
  await seedRole(db, viewerId, SITE, 'viewer')
  typeId = await seedContentType(db, SITE, { slug: 'page', name: 'Pages', singularName: 'Page' })
})
afterAll(teardownTestDb)

const ev = (userId: string, opts: { params?: Record<string, string>, body?: unknown, path?: string } = {}) =>
  createMockEvent({ siteId: SITE, session: { user: { id: userId, name: 'Someone', email: `${userId}@note.test` } }, ...opts }) as unknown as H3Event
const note = (id: string, userId: string, internalNote: string | null) =>
  (patchHandler as Handler)(ev(userId, { params: { id }, body: { internalNote } })) as Promise<{ version: number, internalNote: Note }>
const row = (id: string) => getCurrentTestDb().query.contentItems.findFirst({ where: eq(contentItems.id, id) })

describe('team notes', () => {
  it('an editor notes a published page without changing it or its version', async () => {
    const id = await seedContentItem(getCurrentTestDb(), SITE, typeId, { authorId, slug: 'prices', title: 'Prices', status: 'published', visibility: 'public' })
    const before = await row(id)
    const res = await note(id, editorId, '  Please check the prices  ')
    expect(res.internalNote).toMatchObject({ text: 'Please check the prices', byName: 'Sam Editor' })
    const after = await row(id)
    expect(after?.version).toBe(before?.version)
    expect(after?.updatedAt).toBe(before?.updatedAt)
    expect(afterWrite).not.toHaveBeenCalled()

    // The editor gets it back with a name; the raw columns aren't sent.
    const item = await (getHandler as Handler)(ev(authorId, { params: { id } })) as Record<string, unknown>
    expect(item.internalNote).toMatchObject({ text: 'Please check the prices', byName: 'Sam Editor' })
    expect(item.canNote).toBe(true)
    expect(item).not.toHaveProperty('internalNoteBy')

    // Never in the public page.
    const pub = await (publicPage as Handler)(createMockEvent({ siteId: SITE, params: { slug: 'prices' } }) as unknown as H3Event)
    expect(JSON.stringify(pub)).not.toContain('check the prices')
  })

  it('an author notes their own item even while it is published, but not someone else’s', async () => {
    const own = await seedContentItem(getCurrentTestDb(), SITE, typeId, { authorId, slug: 'own', title: 'Own', status: 'published' })
    expect((await note(own, authorId, 'Fixed now')).internalNote?.text).toBe('Fixed now')
    const other = await seedContentItem(getCurrentTestDb(), SITE, typeId, { authorId: editorId, slug: 'other', title: 'Other', status: 'draft' })
    await expect(note(other, authorId, 'Hi')).rejects.toMatchObject({ statusCode: 403 })
    await expect(note(other, viewerId, 'Hi')).rejects.toMatchObject({ statusCode: 403 })
    const item = await (getHandler as Handler)(ev(viewerId, { params: { id: other } })) as Record<string, unknown>
    expect(item.canNote).toBe(false)
  })

  it('a copy of an item starts without its note', async () => {
    const id = await seedContentItem(getCurrentTestDb(), SITE, typeId, { authorId, slug: 'copy-src', title: 'Copy source', status: 'draft' })
    await note(id, editorId, 'Only about the original')
    const copy = await duplicateContentItem(ev(editorId), SITE, id, editorId)
    expect(await row(copy.id)).toMatchObject({ internalNote: null, internalNoteBy: null, internalNoteAt: null })
  })

  it('a blank note clears it, and a trashed item can’t be noted', async () => {
    const id = await seedContentItem(getCurrentTestDb(), SITE, typeId, { authorId, slug: 'clear-me', title: 'Clear', status: 'draft' })
    await note(id, editorId, 'Something')
    expect((await note(id, editorId, '   ')).internalNote).toBeNull()
    expect(await row(id)).toMatchObject({ internalNote: null, internalNoteBy: null, internalNoteAt: null })
    const gone = await seedContentItem(getCurrentTestDb(), SITE, typeId, { authorId, slug: 'gone', title: 'Gone', status: 'trashed' })
    await expect(note(gone, editorId, 'Hi')).rejects.toMatchObject({ statusCode: 409 })
  })
})
