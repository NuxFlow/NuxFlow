/**
 * Working copies over MCP (plan 25, section B): update_content on a published item saves
 * the change into the item's working copy (content_drafts) instead of the live page, in
 * the shape the editor reads, and the editor's Update applies it as an AI-assisted change.
 * Plus the links an assistant hands the person (adminUrl, liveUrl, create_preview_link).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, desc, eq } from 'drizzle-orm'
import { auditLogs, contentDrafts, contentItems } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'
import { renderTipTap } from '../../shared/lib/render-tiptap'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const afterWrite = vi.fn().mockResolvedValue(undefined)
vi.mock('../../server/utils/content-after-write', () => ({
  afterContentWrite: (...args: unknown[]) => afterWrite(...args),
}))

const { callTool } = await import('../../server/utils/mcp-tools')
const { default: patchHandler } = await import('../../server/api/v1/content/[id].patch')

const SITE = 'site-mcp-wc'
const HOST = 'wc.example.test'
let editorId: string
let authorId: string
let personId: string
let typeId: string

type Role = 'author' | 'editor'
type Handler = (e: H3Event) => Promise<unknown>

function ctx(userId = editorId, role: Role = 'editor') {
  const event = createMockEvent({
    siteId: SITE,
    headers: { host: HOST },
    session: { user: { id: userId, name: 'Agent owner', email: `${userId}@wc.test` } },
  }) as unknown as H3Event
  event.context.apiKeyUserId = userId
  event.context.apiKeyRole = role
  event.context.apiKeyScopes = ['read:content', 'write:content']
  return { event, db: getCurrentTestDb(), siteId: SITE, apiKeyUserId: userId, apiKeyRole: role }
}

const text = (r: { content: { text: string }[] }) => r.content[0]!.text

async function livePage(slug: string, extra: Record<string, unknown> = {}) {
  return seedContentItem(getCurrentTestDb(), SITE, typeId, {
    authorId: editorId, slug, title: 'Live title', status: 'published', visibility: 'public', ...extra,
  })
}
async function row(id: string) {
  return (await getCurrentTestDb().query.contentItems.findFirst({ where: eq(contentItems.id, id) }))!
}
async function draftRow(id: string) {
  return getCurrentTestDb().query.contentDrafts.findFirst({ where: eq(contentDrafts.itemId, id) })
}
async function lastAudit(id: string) {
  const [a] = await getCurrentTestDb().select().from(auditLogs)
    .where(and(eq(auditLogs.resourceId, id), eq(auditLogs.resource, 'content_item')))
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id)).limit(1)
  return a!
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: HOST, locale: 'en' })
  editorId = await seedUser(db, { email: 'agent@wc.test', name: 'Agent Owner' })
  authorId = await seedUser(db, { email: 'author@wc.test', name: 'Ann Author' })
  personId = await seedUser(db, { email: 'person@wc.test', name: 'Pat Person' })
  await seedRole(db, editorId, SITE, 'editor')
  await seedRole(db, authorId, SITE, 'author')
  await seedRole(db, personId, SITE, 'editor')
  typeId = await seedContentType(db, SITE, { slug: 'page', name: 'Pages', singularName: 'Page' })
})
afterAll(teardownTestDb)
beforeEach(() => afterWrite.mockClear())

describe('update_content on a published page', () => {
  it('saves a working copy and leaves the live page and its follow-ups alone', async () => {
    const id = await livePage('wc-basic')
    const before = await row(id)

    const res = await callTool('update_content', { id, title: 'Better title', content: '<p>New opening</p>', changeSummary: 'Rewrote the opening' }, ctx())
    expect(res.isError).toBeFalsy()
    expect(text(res)).toContain('working copy')
    expect(text(res)).toContain(`Review and publish: http://${HOST}/admin/content/${id}`)

    const live = await row(id)
    expect(live.title).toBe('Live title')
    expect(live.version).toBe(before.version)
    expect(afterWrite).not.toHaveBeenCalled()

    const draft = (await draftRow(id))!
    expect(draft.authorId).toBe(editorId)
    expect(draft.data.title).toBe('Better title')
    expect(renderTipTap(draft.data.content)).toContain('New opening')
    expect(draft.data.aiAssist).toEqual({ kind: 'mcp', instruction: '', summary: 'Rewrote the opening' })
    // Never server-set columns.
    for (const key of ['version', 'updatedAt', 'status', 'visibility', 'publishedAt']) expect(draft.data).not.toHaveProperty(key)

    expect((await lastAudit(id)).action).toBe('ai_assisted_start_draft')
  })

  it('adds later changes to the same working copy, and get_content shows it', async () => {
    const id = await livePage('wc-merge')
    await callTool('update_content', { id, title: 'Step one' }, ctx())
    const second = await callTool('update_content', { id, excerpt: 'Step two', expectedDraftVersion: 1 }, ctx())
    expect(text(second)).toContain('Working copy version: 2')
    expect((await lastAudit(id)).action).toBe('ai_assisted_update_draft')

    const got = JSON.parse(text(await callTool('get_content', { id }, ctx()))) as {
      title: string; adminUrl: string; liveUrl: string
      workingCopy: { version: number; savedBy: string; changes: Record<string, unknown> }
    }
    expect(got.title).toBe('Live title')
    expect(got.adminUrl).toBe(`http://${HOST}/admin/content/${id}`)
    expect(got.liveUrl).toBe(`http://${HOST}/wc-merge`)
    expect(got.workingCopy.version).toBe(2)
    expect(got.workingCopy.savedBy).toBe('Agent Owner')
    expect(got.workingCopy.changes).toMatchObject({ title: 'Step one', excerpt: 'Step two' })
    expect(got.workingCopy.changes).not.toHaveProperty('aiAssist')

    const stale = await callTool('update_content', { id, excerpt: 'Old view', expectedDraftVersion: 1 }, ctx())
    expect(stale.isError).toBe(true)
    expect(text(stale)).toContain('now version 2')
  })

  it('keeps the rest of a person\'s working copy when an agent adds to it', async () => {
    const id = await livePage('wc-person')
    // The person's editor saved a working copy (a full form save).
    await (patchHandler as Handler)(createMockEvent({
      siteId: SITE, session: { user: { id: personId, name: 'Pat', email: 'person@wc.test' } }, params: { id },
      body: { target: 'draft', title: 'Pat\'s title', seoDescription: 'Pat wrote this' },
    }) as unknown as H3Event)
    await callTool('update_content', { id, seoTitle: 'Agent SEO title' }, ctx())
    expect((await draftRow(id))!.data).toMatchObject({ title: 'Pat\'s title', seoDescription: 'Pat wrote this', seoTitle: 'Agent SEO title' })
  })

  it('is published by the editor\'s Update as an AI-assisted change the person applied', async () => {
    const id = await livePage('wc-apply')
    await callTool('update_content', { id, title: 'Agent title', content: '## Fresh\n\nWords', changeSummary: 'New heading' }, ctx())

    await (patchHandler as Handler)(createMockEvent({
      siteId: SITE, session: { user: { id: personId, name: 'Pat', email: 'person@wc.test' } }, params: { id },
      body: { applyDraft: true },
    }) as unknown as H3Event)

    const live = await row(id)
    expect(live.title).toBe('Agent title')
    expect(renderTipTap(live.content)).toContain('Fresh</h2>')
    expect(await draftRow(id)).toBeUndefined()
    const audit = await lastAudit(id)
    expect(audit.action).toBe('ai_assisted_update')
    expect(audit.userId).toBe(personId)
  })

  it('keeps settings changes in the working copy without the page password', async () => {
    const id = await livePage('wc-settings', { settings: { access: 'password', passwordHash: 'stored-hash' }, visibility: 'password' })
    const res = await callTool('update_content', { id, featuredImageAlt: 'A blue boat' }, ctx())
    expect(res.isError).toBeFalsy()
    const settings = (await draftRow(id))!.data.settings as Record<string, unknown>
    expect(settings.featuredImage).toEqual({ alt: 'A blue boat', focalX: null, focalY: null })
    expect(settings.access).toBe('password')
    expect(settings).not.toHaveProperty('passwordHash')
    expect(((await row(id)).settings as Record<string, unknown>).passwordHash).toBe('stored-hash')

    const pw = await callTool('update_content', { id, pagePassword: 'new-secret' }, ctx())
    expect(pw.isError).toBe(true)
  })

  it('changes the live page with target "live", and says when a working copy is waiting', async () => {
    const id = await livePage('wc-live')
    await callTool('update_content', { id, excerpt: 'In the working copy' }, ctx())
    const res = await callTool('update_content', { id, title: 'Live now', target: 'live' }, ctx())
    expect(res.isError).toBeFalsy()
    expect(text(res)).toContain('also has a working copy')
    expect(text(res)).toContain(`Live: http://${HOST}/wc-live`)
    expect((await row(id)).title).toBe('Live now')
    expect(afterWrite).toHaveBeenCalled()
    expect(await draftRow(id)).toBeTruthy()
  })

  it('takes a page off the site live, and refuses to put that in a working copy', async () => {
    const id = await livePage('wc-archive')
    expect((await callTool('update_content', { id, status: 'archived', target: 'draft' }, ctx())).isError).toBe(true)
    const res = await callTool('update_content', { id, status: 'archived' }, ctx())
    expect(res.isError).toBeFalsy()
    expect((await row(id)).status).toBe('archived')
    expect(await draftRow(id)).toBeUndefined()
  })

  it('saves straight away on items that aren\'t live', async () => {
    const id = await seedContentItem(getCurrentTestDb(), SITE, typeId, { authorId: editorId, slug: 'wc-draft-item', title: 'Draft', status: 'draft' })
    const res = await callTool('update_content', { id, title: 'Draft two' }, ctx())
    expect(text(res)).toContain('successfully updated')
    expect((await row(id)).title).toBe('Draft two')
    expect(await draftRow(id)).toBeUndefined()
  })
})

describe('create_preview_link', () => {
  it('gives a link on this site that shows the working copy, and follows the edit rule', async () => {
    const id = await livePage('wc-preview')
    await callTool('update_content', { id, title: 'Preview me' }, ctx())
    const res = await callTool('create_preview_link', { id }, ctx())
    const link = JSON.parse(text(res)) as { url: string; showsWorkingCopy: boolean }
    expect(link.url).toMatch(new RegExp(`^http://${HOST.replace(/\./g, '\\.')}/api/preview/[0-9a-f]{64}$`))
    expect(link.showsWorkingCopy).toBe(true)
    expect((await row(id)).previewToken).toBe(link.url.split('/').pop())
    // The same link again while it's valid.
    expect(JSON.parse(text(await callTool('create_preview_link', { id }, ctx()))).url).toBe(link.url)

    // An author can't preview someone else's published page.
    const refused = await callTool('create_preview_link', { id }, ctx(authorId, 'author'))
    expect(refused.isError).toBe(true)
  })
})
