/**
 * Working copies of live pages (MYSTUFF/plan/21-live-page-drafts.md, content-drafts.ts).
 *
 * Editing a published page used to write the live page every 10 seconds. Now the editor
 * saves with `target: 'draft'`, which must leave the live row and everything that follows
 * a save (cache, search, emails, hooks — afterContentWrite) alone, until Update.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, desc, eq } from 'drizzle-orm'
import { auditLogs, contentDrafts, contentItems, contentRevisions } from '@nuxflow/db/schema'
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
const { default: previewLinkHandler } = await import('../../server/api/v1/content/[id]/preview-link.post')
const { default: pageHandler } = await import('../../server/api/public/pages/[...slug].get')
const { default: restoreHandler } = await import('../../server/api/v1/content/[id]/revisions/[revisionId]/restore.post')
const { PREVIEW_COOKIE } = await import('../../server/utils/preview')

const SITE = 'site-drafts-01'
let editorId: string
let otherEditorId: string
let typeId: string

type Handler = (e: H3Event) => Promise<unknown>
type PatchResult = { id: string, version: number, draft?: { version: number, updatedAt: string } | null }

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'drafts.localhost' })
  editorId = await seedUser(db, { email: 'editor@drafts.test', name: 'Sam Editor' })
  otherEditorId = await seedUser(db, { email: 'other@drafts.test', name: 'Alex Other' })
  await seedRole(db, editorId, SITE, 'editor')
  await seedRole(db, otherEditorId, SITE, 'editor')
  typeId = await seedContentType(db, SITE, { slug: 'page', name: 'Pages', singularName: 'Page' })
})
afterAll(teardownTestDb)
beforeEach(() => afterWrite.mockClear())

function as(userId: string) {
  return { user: { id: userId, name: 'Someone', email: `${userId}@drafts.test` } }
}

function patch(id: string, body: Record<string, unknown>, userId = editorId) {
  return (patchHandler as Handler)(createMockEvent({
    siteId: SITE, session: as(userId), params: { id }, body,
  }) as unknown as H3Event) as Promise<PatchResult>
}

async function livePage(slug: string) {
  return seedContentItem(getCurrentTestDb(), SITE, typeId, {
    authorId: editorId, slug, title: 'Live title', status: 'published', visibility: 'public',
  })
}

async function row(id: string) {
  return getCurrentTestDb().query.contentItems.findFirst({ where: eq(contentItems.id, id) })
}
async function draftRow(id: string) {
  return getCurrentTestDb().query.contentDrafts.findFirst({ where: eq(contentDrafts.itemId, id) })
}

describe('saving a live page as a working copy', () => {
  it('keeps the change off the live page and runs nothing that follows a save', async () => {
    const id = await livePage('draft-keeps-live')
    const before = await row(id)

    const res = await patch(id, { title: 'Half-typed tit', target: 'draft', saveMode: 'autosave', status: 'published', expectedVersion: before!.version })

    expect(res.draft?.version).toBe(1)
    expect(res.version).toBe(before!.version)
    const after = await row(id)
    expect(after!.title).toBe('Live title')
    expect(after!.version).toBe(before!.version)
    expect(afterWrite).not.toHaveBeenCalled()
    const draft = await draftRow(id)
    expect(draft!.data).toMatchObject({ title: 'Half-typed tit' })
    expect(draft!.data).not.toHaveProperty('status')
    expect(draft!.baseVersion).toBe(before!.version)
  })

  it('refuses a save over a newer working copy from another tab', async () => {
    const id = await livePage('draft-two-tabs')
    await patch(id, { title: 'Tab A', target: 'draft' })
    const second = await patch(id, { title: 'Tab A again', target: 'draft', expectedDraftVersion: 1 })
    expect(second.draft?.version).toBe(2)

    await expect(patch(id, { title: 'Tab B', target: 'draft', expectedDraftVersion: 1 }))
      .rejects.toMatchObject({ statusCode: 409, data: { code: 'draft_conflict' } })
    expect((await draftRow(id))!.data).toMatchObject({ title: 'Tab A again' })
  })

  it('never stores a typed page password in the working copy', async () => {
    const id = await livePage('draft-no-password')
    await patch(id, { title: 'With password', target: 'draft', pagePassword: 'hunter2-secret' })
    expect(JSON.stringify((await draftRow(id))!.data)).not.toContain('hunter2')
  })

  it('saves straight to the page when it is not live', async () => {
    const id = await seedContentItem(getCurrentTestDb(), SITE, typeId, {
      authorId: editorId, slug: 'draft-not-live', title: 'Not live', status: 'draft', publishedAt: null,
    })
    const res = await patch(id, { title: 'Changed', target: 'draft' })
    expect(res.draft).toBeUndefined()
    expect((await row(id))!.title).toBe('Changed')
    expect(await draftRow(id)).toBeUndefined()
  })

  it('is returned to people who can edit, with who saved it', async () => {
    const id = await livePage('draft-get')
    await patch(id, { title: 'Work in progress', target: 'draft' })
    const res = await (getHandler as Handler)(createMockEvent({
      siteId: SITE, session: as(editorId), params: { id },
    }) as unknown as H3Event) as { title: string, draft: { data: { title: string }, authorName: string, version: number } }
    expect(res.title).toBe('Live title')
    expect(res.draft.data.title).toBe('Work in progress')
    expect(res.draft.authorName).toBe('Sam Editor')
  })
})

describe('Update and Discard', () => {
  it('Update puts the working copy live once, records a revision and removes it', async () => {
    const id = await livePage('draft-update')
    const before = await row(id)
    await patch(id, { title: 'New title', content: { type: 'doc', content: [] }, target: 'draft' })
    expect(afterWrite).not.toHaveBeenCalled()

    const res = await patch(id, { applyDraft: true, status: 'published', expectedVersion: before!.version, saveMode: 'manual' })

    expect(res.version).toBe(before!.version + 1)
    expect(res.draft).toBeNull()
    expect((await row(id))!.title).toBe('New title')
    expect(await draftRow(id)).toBeUndefined()
    expect(afterWrite).toHaveBeenCalledTimes(1)
    const revision = await getCurrentTestDb().query.contentRevisions.findFirst({
      where: eq(contentRevisions.itemId, id), orderBy: [desc(contentRevisions.createdAt)],
    })
    expect(revision?.title).toBe('Live title')
  })

  it('Update with the request on top of the working copy', async () => {
    const id = await livePage('draft-update-on-top')
    await patch(id, { title: 'From the draft', excerpt: 'Draft excerpt', target: 'draft' })
    await patch(id, { applyDraft: true, title: 'Typed just before Update' })
    const live = await row(id)
    expect(live!.title).toBe('Typed just before Update')
    expect(live!.excerpt).toBe('Draft excerpt')
  })

  it('Update is refused when the live page changed meanwhile, and the working copy is kept', async () => {
    const id = await livePage('draft-live-changed')
    const before = await row(id)
    await patch(id, { title: 'My working copy', target: 'draft' })
    // Someone else (or an API key, MCP, a bulk action) writes the live page.
    await patch(id, { excerpt: 'Changed live' }, otherEditorId)

    await expect(patch(id, { applyDraft: true, expectedVersion: before!.version }))
      .rejects.toMatchObject({ statusCode: 409 })
    expect((await draftRow(id))!.data).toMatchObject({ title: 'My working copy' })
    expect((await row(id))!.title).toBe('Live title')

    // "Replace it with my version": Update against the current version.
    await patch(id, { applyDraft: true, expectedVersion: before!.version + 1 })
    expect((await row(id))!.title).toBe('My working copy')
    expect(await draftRow(id)).toBeUndefined()
  })

  it('Update with nothing different still removes the working copy', async () => {
    const id = await livePage('draft-update-same')
    await patch(id, { title: 'Live title', target: 'draft' })
    const res = await patch(id, { applyDraft: true })
    expect(res.draft).toBeNull()
    expect(await draftRow(id)).toBeUndefined()
  })

  it('records a kept AI suggestion from an earlier save when Update runs', async () => {
    const id = await livePage('draft-ai')
    await patch(id, { title: 'AI title', target: 'draft', aiAssist: { kind: 'text', instruction: 'Shorter', summary: '' } })
    await patch(id, { title: 'AI title, edited', target: 'draft' })
    await patch(id, { applyDraft: true })
    const log = await getCurrentTestDb().query.auditLogs.findFirst({
      where: and(eq(auditLogs.resourceId, id), eq(auditLogs.siteId, SITE), eq(auditLogs.action, 'ai_assisted_update')),
    })
    expect(log).toBeTruthy()
  })

  it('Discard removes the working copy and leaves the live page alone', async () => {
    const id = await livePage('draft-discard')
    const before = await row(id)
    await patch(id, { title: 'Throw me away', target: 'draft' })
    const res = await patch(id, { discardDraft: true, title: 'Ignored' })
    expect(res.draft).toBeNull()
    expect(await draftRow(id)).toBeUndefined()
    const after = await row(id)
    expect(after!.title).toBe('Live title')
    expect(after!.version).toBe(before!.version)
    expect(afterWrite).not.toHaveBeenCalled()
  })

  it('taking the page off the site folds the working copy into it', async () => {
    const id = await livePage('draft-unpublish')
    await patch(id, { title: 'Unfinished rewrite', target: 'draft' })
    await patch(id, { status: 'draft' })
    const live = await row(id)
    expect(live!.status).toBe('draft')
    expect(live!.title).toBe('Unfinished rewrite')
    expect(await draftRow(id)).toBeUndefined()
  })

  it('a plain live save (API key, MCP) leaves the working copy for its owner', async () => {
    const id = await livePage('draft-left-alone')
    await patch(id, { title: 'Mine', target: 'draft' })
    await patch(id, { excerpt: 'From the API' }, otherEditorId)
    expect((await row(id))!.excerpt).toBe('From the API')
    expect((await draftRow(id))!.data).toMatchObject({ title: 'Mine' })
  })
})

describe('preview and history on a live page', () => {
  it('the preview link shows the working copy; the public page stays live', async () => {
    const id = await livePage('draft-preview')
    await patch(id, { title: 'Previewed title', target: 'draft' })
    const { url } = await (previewLinkHandler as Handler)(createMockEvent({
      siteId: SITE, session: as(editorId), params: { id }, headers: { host: 'drafts.localhost' },
    }) as unknown as H3Event) as { url: string }
    const token = url.split('/').pop()!

    const preview = await (pageHandler as Handler)(createMockEvent({
      siteId: SITE, params: { slug: 'draft-preview' }, cookies: { [PREVIEW_COOKIE]: token },
    }) as unknown as H3Event) as { title: string }
    expect(preview.title).toBe('Previewed title')

    const live = await (pageHandler as Handler)(createMockEvent({
      siteId: SITE, params: { slug: 'draft-preview' },
    }) as unknown as H3Event) as { title: string }
    expect(live.title).toBe('Live title')
  })

  it('restoring an old version of a live page puts it in the working copy, not on the site', async () => {
    const id = await livePage('draft-restore')
    const before = await row(id)
    // A real update, so there's a revision of "Live title" to go back to.
    await patch(id, { title: 'Second title', target: 'draft' })
    await patch(id, { applyDraft: true })
    const revision = await getCurrentTestDb().query.contentRevisions.findFirst({
      where: eq(contentRevisions.itemId, id), orderBy: [desc(contentRevisions.createdAt)],
    })
    afterWrite.mockClear()

    const res = await (restoreHandler as Handler)(createMockEvent({
      siteId: SITE, session: as(editorId), params: { id, revisionId: revision!.id }, body: { scope: 'full' },
    }) as unknown as H3Event) as { toWorkingCopy?: boolean }

    expect(res.toWorkingCopy).toBe(true)
    expect((await row(id))!.title).toBe('Second title')
    expect((await row(id))!.version).toBe(before!.version + 1)
    expect((await draftRow(id))!.data).toMatchObject({ title: 'Live title' })
    expect(JSON.stringify((await draftRow(id))!.data)).not.toContain('passwordHash')
  })
})
