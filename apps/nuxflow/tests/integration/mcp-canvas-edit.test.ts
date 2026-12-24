/**
 * get_canvas_page + edit_canvas_page (plan 25, D3): an agent changes a few blocks of a
 * Canvas page by id. Drafts change straight away; a published page's edits go into its
 * working copy, and a second edit builds on that copy.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { auditLogs, contentDrafts, contentItems } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
vi.mock('../../server/utils/content-after-write', () => ({
  afterContentWrite: vi.fn().mockResolvedValue(undefined),
}))

const { callTool } = await import('../../server/utils/mcp-tools')

const SITE = 'site-mcp-canvas-edit'
type Role = 'editor' | 'author'
const ids: Record<Role, string> = { editor: '', author: '' }
let canvasType: string

function ctx(role: Role = 'editor') {
  const userId = ids[role]
  const event = createMockEvent({ siteId: SITE, session: { user: { id: userId, name: role, email: `${role}@canvas.test` } } }) as unknown as H3Event
  event.context.apiKeyUserId = userId
  event.context.apiKeyRole = role
  event.context.apiKeyScopes = ['read:content', 'write:content']
  return { event, db: getCurrentTestDb(), siteId: SITE, apiKeyUserId: userId, apiKeyRole: role }
}

const text = (r: { content: { text: string }[] }) => r.content[0]!.text
const json = (r: { content: { text: string }[] }) => JSON.parse(text(r))

const page = () => ({
  type: 'canvas',
  blocks: [
    { id: 'hero1', type: 'canvas-hero', props: { headline: 'Welcome', subtext: 'Keep me' } },
    { id: 'text1', type: 'canvas-text', props: { content: '<p>Old words</p>' } },
  ],
})

async function stored(id: string) {
  const row = await getCurrentTestDb().query.contentItems.findFirst({ where: eq(contentItems.id, id) })
  return (typeof row!.content === 'string' ? JSON.parse(row!.content) : row!.content) as { blocks: { id: string; type: string; props: Record<string, unknown> }[] }
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'mcp-canvas-edit.test', locale: 'en' })
  for (const role of ['editor', 'author'] as const) {
    ids[role] = await seedUser(db, { name: role, email: `${role}@canvas.test` })
    await seedRole(db, ids[role], SITE, role)
  }
  canvasType = await seedContentType(db, SITE, { slug: 'canvas', name: 'Canvas pages', singularName: 'Canvas page' })
})

afterAll(teardownTestDb)

describe('edit_canvas_page', () => {
  it('changes an author\'s own draft straight away, keeping what wasn\'t touched', async () => {
    const id = await seedContentItem(getCurrentTestDb(), SITE, canvasType, { status: 'draft', authorId: ids.author, content: page() })
    const read = json(await callTool('get_canvas_page', { id }, ctx('author')))
    expect(read.showing).toBe('live')
    expect(read.blocks.map((b: { id: string }) => b.id)).toEqual(['hero1', 'text1'])

    const res = await callTool('edit_canvas_page', {
      id,
      expectedVersion: read.version,
      edits: [
        { op: 'update', id: 'hero1', props: { headline: 'Hello there' } },
        { op: 'insert', block: { type: 'canvas-text', props: { content: '<p>New bit</p>' } }, after: 'hero1' },
        { op: 'remove', id: 'text1' },
      ],
    }, ctx('author'))
    expect(text(res)).toMatch(/^Success/)
    expect(text(res)).toContain('Changed headline on canvas-hero hero1')

    const blocks = (await stored(id)).blocks
    expect(blocks).toHaveLength(2)
    expect(blocks[0]!.props).toMatchObject({ headline: 'Hello there', subtext: 'Keep me' })
    expect(blocks[1]!.props.content).toBe('<p>New bit</p>')

    const log = await getCurrentTestDb().query.auditLogs.findFirst({ where: and(eq(auditLogs.siteId, SITE), eq(auditLogs.resourceId, id)) })
    expect(log!.action).toBe('ai_assisted_update')
  })

  it('puts edits to a published page in its working copy, and builds on it next time', async () => {
    const id = await seedContentItem(getCurrentTestDb(), SITE, canvasType, { content: page() })
    const first = await callTool('edit_canvas_page', { id, edits: [{ op: 'update', id: 'hero1', props: { headline: 'Draft headline' } }], changeSummary: 'Friendlier headline' }, ctx())
    expect(text(first)).toContain('working copy')
    expect((await stored(id)).blocks[0]!.props.headline).toBe('Welcome')

    const read = json(await callTool('get_canvas_page', { id }, ctx()))
    expect(read.showing).toBe('working copy')
    expect(read.blocks[0].props.headline).toBe('Draft headline')
    const live = json(await callTool('get_canvas_page', { id, version: 'live' }, ctx()))
    expect(live.blocks[0].props.headline).toBe('Welcome')

    await callTool('edit_canvas_page', { id, expectedDraftVersion: read.workingCopyVersion, edits: [{ op: 'update', id: 'text1', props: { content: '<p>Draft words</p>' } }] }, ctx())
    const draft = await getCurrentTestDb().query.contentDrafts.findFirst({ where: eq(contentDrafts.itemId, id) })
    const blocks = (draft!.data as { content: { blocks: { props: Record<string, unknown> }[] } }).content.blocks
    expect(blocks[0]!.props.headline).toBe('Draft headline')
    expect(blocks[1]!.props.content).toBe('<p>Draft words</p>')

    const stale = await callTool('edit_canvas_page', { id, expectedDraftVersion: read.workingCopyVersion, edits: [{ op: 'remove', id: 'text1' }] }, ctx())
    expect(text(stale)).toContain('working copy has been changed')
  })

  it('refuses bad edits and pages that aren\'t Canvas, saving nothing', async () => {
    const id = await seedContentItem(getCurrentTestDb(), SITE, canvasType, { status: 'draft', content: page() })
    expect(text(await callTool('edit_canvas_page', { id, edits: [{ op: 'remove', id: 'ghost' }] }, ctx()))).toContain('Nothing was saved')
    expect(text(await callTool('edit_canvas_page', { id, edits: [{ op: 'insert', block: { type: 'made-up' } }] }, ctx()))).toContain('unknown block type')
    expect((await stored(id)).blocks).toHaveLength(2)

    const prose = await seedContentItem(getCurrentTestDb(), SITE, canvasType, { status: 'draft' })
    expect(text(await callTool('edit_canvas_page', { id: prose, edits: [{ op: 'remove', id: 'x' }] }, ctx()))).toContain('isn\'t a Canvas page')
    expect(text(await callTool('get_canvas_page', { id: prose }, ctx()))).toContain('isn\'t a Canvas page')
  })
})
