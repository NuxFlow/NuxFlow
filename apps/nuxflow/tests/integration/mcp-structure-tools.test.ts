/**
 * MCP tools for site structure and upkeep (plan 25, E3, E4, E6–E10): availability, revisions,
 * forms, media folders, content types, checklist, audit log, homepage and saved blocks.
 * Same role floors as their admin screens; writes recorded as AI-assisted.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { auditLogs, availabilityBlocks, canvasTemplates, contentItems, contentRevisions, contentTypes, forms, media } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem, seedMedia, seedMediaFolder } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { callTool } = await import('../../server/utils/mcp-tools')

const SITE = 'site-mcp-structure'
const OTHER = 'site-mcp-structure-other'
type Role = 'admin' | 'editor' | 'author'
const ids: Record<Role, string> = { admin: '', editor: '', author: '' }
let pageType: string

function ctx(role: Role = 'admin') {
  const userId = ids[role]
  const event = createMockEvent({ siteId: SITE, session: { user: { id: userId, name: role, email: `${role}@structure.test` } } }) as unknown as H3Event
  event.context.apiKeyUserId = userId
  event.context.apiKeyRole = role
  event.context.apiKeyScopes = ['read:content', 'write:content', 'read:personal', 'manage:settings']
  return { event, db: getCurrentTestDb(), siteId: SITE, apiKeyUserId: userId, apiKeyRole: role }
}

const text = (r: { content: { text: string }[] }) => r.content[0]!.text
const json = (r: { content: { text: string }[] }) => JSON.parse(text(r))

function isoDaysAhead(days: number) {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'mcp-structure.test', locale: 'en' })
  await seedSite(db, { id: OTHER, domain: 'mcp-structure-other.test', locale: 'en' })
  for (const role of ['admin', 'editor', 'author'] as const) {
    ids[role] = await seedUser(db, { name: role, email: `${role}@structure.test` })
    await seedRole(db, ids[role], SITE, role)
  }
  pageType = await seedContentType(db, SITE, { slug: 'page', name: 'Pages', singularName: 'Page' })
})

afterAll(teardownTestDb)

describe('availability', () => {
  it('blocks and frees nights, never showing followed calendar links', async () => {
    const item = await seedContentItem(getCurrentTestDb(), SITE, pageType, { title: 'Cottage' })
    const start = isoDaysAhead(10)
    const end = isoDaysAhead(13)
    expect((await callTool('block_dates', { item, start, end, note: 'Owner staying' }, ctx('author'))).isError).toBe(true)

    const blocked = json(await callTool('block_dates', { item, start, end, note: 'Owner staying' }, ctx('editor')))
    expect(blocked.blocked).toBe(true)
    const read = await callTool('get_availability', { item }, ctx('editor'))
    expect(text(read)).not.toContain('exportUrl')
    expect(json(read).blockedByHand).toEqual([{ id: blocked.id, firstNight: start, leaveDate: end, note: 'Owner staying' }])

    await callTool('unblock_dates', { item, id: blocked.id }, ctx('editor'))
    const left = await getCurrentTestDb().select().from(availabilityBlocks).where(eq(availabilityBlocks.contentItemId, item))
    expect(left).toHaveLength(0)
  })
})

describe('restore_revision', () => {
  it('restores a draft straight away and a live page into its working copy', async () => {
    const db = getCurrentTestDb()
    const draft = await seedContentItem(db, SITE, pageType, { title: 'Now', status: 'draft' })
    const revId = ulid()
    await db.insert(contentRevisions).values({ id: revId, itemId: draft, title: 'Before', content: { type: 'doc', content: [] } })
    expect((await callTool('restore_revision', { id: draft, revisionId: revId }, ctx('author'))).isError).toBe(true)
    const res = await callTool('restore_revision', { id: draft, revisionId: revId, scope: 'content', changeSummary: 'Undo' }, ctx('editor'))
    expect(res.isError).toBeFalsy()
    const row = await db.query.contentItems.findFirst({ where: eq(contentItems.id, draft) })
    expect(row?.title).toBe('Before')
    const audit = await db.query.auditLogs.findFirst({ where: and(eq(auditLogs.siteId, SITE), eq(auditLogs.resourceId, revId)) })
    expect(audit?.action).toBe('ai_assisted_restore')

    const live = await seedContentItem(db, SITE, pageType, { title: 'Live now' })
    const liveRev = ulid()
    await db.insert(contentRevisions).values({ id: liveRev, itemId: live, title: 'Live before', content: { type: 'doc', content: [] } })
    const toDraft = await callTool('restore_revision', { id: live, revisionId: liveRev }, ctx('editor'))
    expect(text(toDraft)).toContain('working copy')
    expect((await db.query.contentItems.findFirst({ where: eq(contentItems.id, live) }))?.title).toBe('Live now')
  })
})

describe('forms', () => {
  it('makes a draft form, edits it, and refuses outside redirects', async () => {
    const fields = [
      { type: 'text', label: 'Your name', name: 'name', required: true },
      { type: 'email', label: 'Email', name: 'email', required: true },
    ]
    expect((await callTool('save_form', { name: 'Enquiry', slug: 'enquiry', fields }, ctx('author'))).isError).toBe(true)
    const made = json(await callTool('save_form', { name: 'Enquiry', slug: 'enquiry', fields, changeSummary: 'New form' }, ctx('editor')))
    expect(made.status).toBe('draft')
    const stored = await getCurrentTestDb().query.forms.findFirst({ where: eq(forms.id, made.id) })
    expect(stored?.fields.map(f => f.name)).toEqual(['name', 'email'])
    expect(stored?.fields.every(f => f.id)).toBe(true)

    const outside = await callTool('save_form', { form: 'enquiry', redirectUrl: 'https://evil.example/' }, ctx('editor'))
    expect(text(outside)).toContain('path on this site')

    const nameId = stored!.fields[0]!.id
    await callTool('save_form', { form: 'enquiry', fields: [...fields, { type: 'textarea', label: 'Message', name: 'message' }], redirectUrl: '/thanks' }, ctx('editor'))
    const after = await getCurrentTestDb().query.forms.findFirst({ where: eq(forms.id, made.id) })
    expect(after?.fields).toHaveLength(3)
    expect(after?.fields[0]!.id).toBe(nameId)
    expect(after?.redirectUrl).toBe('/thanks')

    const bad = await callTool('save_form', { form: 'enquiry', fields: [{ type: 'nope', label: 'x', name: 'x' }] }, ctx('editor'))
    expect(text(bad)).toMatch(/^Error/)

    const list = json(await callTool('get_form', {}, ctx('editor')))
    expect(list.find((f: { slug: string }) => f.slug === 'enquiry').questions).toBe(3)
    const one = json(await callTool('get_form', { form: made.id }, ctx('editor')))
    expect(one.emailsTheTeam).toBe(false)
  })
})

describe('media folders', () => {
  it('makes folders and moves files, authors only their own', async () => {
    const db = getCurrentTestDb()
    const folder = json(await callTool('save_media_folder', { name: 'Holiday' }, ctx('editor')))
    expect(folder.created).toBe(true)
    expect((await callTool('save_media_folder', { name: 'Nope' }, ctx('author'))).isError).toBe(true)

    const mine = await seedMedia(db, SITE, { uploadedBy: ids.author })
    const theirs = await seedMedia(db, SITE, { uploadedBy: ids.editor })
    const elsewhere = await seedMedia(db, OTHER)
    const moved = json(await callTool('move_media', { ids: [mine, theirs, elsewhere, 'missing'], folderId: folder.id }, ctx('author')))
    expect(moved).toEqual({ moved: 1, alreadyThere: 0, notYours: 1, notFound: [elsewhere, 'missing'] })
    expect((await db.query.media.findFirst({ where: eq(media.id, mine) }))?.folderId).toBe(folder.id)

    const otherFolder = await seedMediaFolder(db, OTHER)
    expect(text(await callTool('move_media', { ids: [theirs], folderId: otherFolder }, ctx('editor')))).toContain('not found')

    const list = json(await callTool('list_media_folders', {}, ctx('author')))
    expect(list.folders.find((f: { id: string }) => f.id === folder.id).files).toBe(1)
  })
})

describe('save_content_type', () => {
  it('makes a type with fields, admin only', async () => {
    const fields = [{ key: 'price', label: 'Price', type: 'number', prefix: '£' }]
    expect((await callTool('save_content_type', { name: 'Properties', singularName: 'Property', slug: 'property', fields }, ctx('editor'))).isError).toBe(true)
    const made = json(await callTool('save_content_type', { name: 'Properties', singularName: 'Property', slug: 'property', fields }, ctx('admin')))
    expect(made.set).toContain('schema')
    const row = await getCurrentTestDb().query.contentTypes.findFirst({ where: eq(contentTypes.id, made.id) })
    expect(JSON.stringify(row?.schema)).toContain('price')

    const renamed = json(await callTool('save_content_type', { id: made.id, name: 'Homes' }, ctx('admin')))
    expect(renamed.changed).toContain('name')
    expect(text(await callTool('save_content_type', { id: made.id, slug: 'home' }, ctx('admin')))).toContain('can\'t be changed')
  })
})

describe('checklist and audit log', () => {
  it('admins read them, editors can\'t', async () => {
    expect((await callTool('get_audit_log', {}, ctx('editor'))).isError).toBe(true)
    const log = json(await callTool('get_audit_log', { days: 1, limit: 100 }, ctx('admin')))
    expect(log.entries.length).toBeGreaterThan(0)
    const forms = json(await callTool('get_audit_log', { resource: 'form' }, ctx('admin')))
    expect(forms.entries.every((e: { resource: string }) => e.resource === 'form')).toBe(true)

    expect((await callTool('get_site_checklist', {}, ctx('editor'))).isError).toBe(true)
    const list = json(await callTool('get_site_checklist', {}, ctx('admin')))
    expect(Array.isArray(list.items)).toBe(true)
  })
})

describe('set_homepage', () => {
  it('swaps a live page in, refuses drafts', async () => {
    const db = getCurrentTestDb()
    const oldHome = await seedContentItem(db, SITE, pageType, { title: 'Home', slug: 'home' })
    const draft = await seedContentItem(db, SITE, pageType, { title: 'Draft', status: 'draft' })
    expect(text(await callTool('set_homepage', { id: draft }, ctx('editor')))).toContain('already live')
    const live = await seedContentItem(db, SITE, pageType, { title: 'New home', slug: 'welcome' })
    const res = json(await callTool('set_homepage', { id: live, changeSummary: 'New homepage' }, ctx('editor')))
    expect(res.homepage).toBe(live)
    expect((await db.query.contentItems.findFirst({ where: eq(contentItems.id, live) }))?.slug).toBe('home')
    expect((await db.query.contentItems.findFirst({ where: eq(contentItems.id, oldHome) }))?.status).toBe('draft')
  })
})

describe('saved blocks', () => {
  it('lists this site\'s saved blocks and lets agents place a global block by id', async () => {
    const db = getCurrentTestDb()
    const globalId = ulid()
    await db.insert(canvasTemplates).values([
      { id: globalId, siteId: SITE, name: 'Opening times banner', kind: 'global', blocks: [{ id: 'b1', type: 'canvas-text', props: {} }] },
      { id: ulid(), siteId: OTHER, name: 'Not ours', kind: 'section', blocks: [] },
    ])
    const list = json(await callTool('list_saved_blocks', {}, ctx('author')))
    expect(list.map((b: { name: string }) => b.name)).toEqual(['Opening times banner'])
    expect(list[0].blockTypes).toEqual(['canvas-text'])
    const one = json(await callTool('list_saved_blocks', { id: globalId }, ctx('author')))
    expect(one.blocks).toHaveLength(1)

    const canvasType = await seedContentType(db, SITE, { slug: 'canvas', name: 'Canvas pages', singularName: 'Canvas page' })
    const bad = await callTool('create_content', {
      title: 'Bad global', slug: 'bad-global', type: 'canvas', content: JSON.stringify({ type: 'canvas', blocks: [{ type: 'canvas-global', props: { templateId: 'made-up' } }] }),
    }, ctx('editor'))
    expect(text(bad)).toContain('list_saved_blocks')
    const good = await callTool('create_content', {
      title: 'Good global', slug: 'good-global', type: 'canvas', content: JSON.stringify({ type: 'canvas', blocks: [{ type: 'canvas-global', props: { templateId: globalId } }] }),
    }, ctx('editor'))
    expect(good.isError).toBeFalsy()
    expect(canvasType).toBeTruthy()
  })
})
