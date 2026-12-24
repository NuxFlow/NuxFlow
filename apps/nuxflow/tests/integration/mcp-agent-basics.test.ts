/**
 * MCP basics for outside agents (plan 25, section A + C2): content sent as HTML/Markdown is
 * stored as rich text (it used to publish blank), update_content's version check, the
 * membership tier list, podcast/intake-form/featured-image settings, and tool annotations.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { contentItems, forms, membershipTiers } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType } from '../helpers/seed'
import { renderTipTap } from '../../shared/lib/render-tiptap'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { callTool, listToolDescriptors } = await import('../../server/utils/mcp-tools')
const { isKnownWriteTool, isReadToolName } = await import('../../server/utils/mcp-guidance')

const SITE = 'site-mcp-basics'
let editorId: string

function ctx() {
  const event = createMockEvent({
    siteId: SITE,
    session: { user: { id: editorId, name: 'Editor', email: 'ed@basics.test' } },
  }) as unknown as H3Event
  event.context.apiKeyUserId = editorId
  event.context.apiKeyRole = 'editor'
  event.context.apiKeyScopes = ['read:content', 'write:content']
  return { event, db: getCurrentTestDb(), siteId: SITE, apiKeyUserId: editorId, apiKeyRole: 'editor' as const }
}

const text = (r: { content: { text: string }[] }) => r.content[0]!.text
const idOf = (r: { content: { text: string }[] }) => text(r).match(/ID:\s*(\S+)/)![1]!

async function row(id: string) {
  return (await getCurrentTestDb().query.contentItems.findFirst({ where: eq(contentItems.id, id) }))!
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'mcp-basics.test', locale: 'en' })
  editorId = await seedUser(db, { name: 'Editor', email: 'ed@basics.test' })
  await seedRole(db, editorId, SITE, 'editor')
  await seedContentType(db, SITE, { slug: 'page', name: 'Pages', singularName: 'Page' })
  await seedContentType(db, SITE, { slug: 'post', name: 'Posts', singularName: 'Post' })
  await db.insert(membershipTiers).values([
    { id: 'tier-basic', siteId: SITE, name: 'Basic', price: 5, currency: 'GBP', interval: 'month' },
    { id: 'tier-old', siteId: SITE, name: 'Old', price: 9, currency: 'GBP', interval: 'year', isActive: false },
  ])
  await db.insert(forms).values({ id: 'form-intake', siteId: SITE, name: 'Intake', slug: 'intake', fields: [] })
})

afterAll(teardownTestDb)

describe('MCP content formats', () => {
  it('stores HTML as rich text that renders on the page', async () => {
    const res = await callTool('create_content', { type: 'post', title: 'Hello', slug: 'html-post', content: '<h2>Opening times</h2><p>We open at <strong>nine</strong>.</p><script>alert(1)</script>' }, ctx())
    expect(res.isError).toBeFalsy()
    const stored = (await row(idOf(res))).content as { type: string }
    expect(stored.type).toBe('doc')
    const html = renderTipTap(stored)
    expect(html).toContain('Opening times</h2>')
    expect(html).toContain('<strong>nine</strong>')
    expect(html).not.toContain('alert')
  })

  it('stores Markdown as rich text', async () => {
    const res = await callTool('create_content', { type: 'post', title: 'Md', slug: 'md-post', content: '## Menu\n\n- Soup\n- **Bread**\n\nSee [our page](/about).' }, ctx())
    expect(res.isError).toBeFalsy()
    const html = renderTipTap((await row(idOf(res))).content)
    expect(html).toContain('Menu</h2>')
    expect(html).toContain('<li>')
    expect(html).toContain('<strong>Bread</strong>')
    expect(html).toContain('href="/about"')
  })

  it('reads contentFormat "markdown" for text that has tags in it', async () => {
    const res = await callTool('create_content', { type: 'post', title: 'Mixed', slug: 'mixed-post', content: '# Title <3 everyone', contentFormat: 'markdown' }, ctx())
    expect(renderTipTap((await row(idOf(res))).content)).toContain('Title &lt;3 everyone</h1>')
  })

  it('keeps TipTap JSON, also when it arrives as a JSON string', async () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'From JSON' }] }] }
    const asObject = await callTool('create_content', { title: 'Obj', slug: 'obj-post', content: doc }, ctx())
    expect((await row(idOf(asObject))).content).toEqual(doc)
    const asString = await callTool('create_content', { title: 'Str', slug: 'str-post', content: JSON.stringify(doc) }, ctx())
    expect((await row(idOf(asString))).content).toEqual(doc)
  })

  it('keeps a Canvas page and refuses a malformed one', async () => {
    const canvas = { type: 'canvas', blocks: [{ id: 'b1', type: 'canvas-text', props: { content: '<p>Hi</p>' } }] }
    const ok = await callTool('create_content', { title: 'Canvas', slug: 'canvas-page', content: canvas }, ctx())
    expect((await row(idOf(ok))).content).toEqual(canvas)

    const bad = await callTool('create_content', { title: 'Bad', slug: 'bad-canvas', content: { type: 'canvas', blocks: 'nope' } }, ctx())
    expect(bad.isError).toBe(true)
    expect(text(bad)).toContain('Canvas page')
    const junk = await callTool('create_content', { title: 'Junk', slug: 'junk', content: { hello: 'world' } }, ctx())
    expect(junk.isError).toBe(true)
  })

  it('converts HTML sent to update_content and create_translation', async () => {
    const id = idOf(await callTool('create_content', { title: 'Upd', slug: 'upd-post', content: '<p>Old</p>' }, ctx()))
    await callTool('update_content', { id, content: '<p>New words</p>' }, ctx())
    expect(renderTipTap((await row(id)).content)).toContain('New words')

    const fr = await callTool('create_translation', { sourceId: id, locale: 'fr', title: 'Upd FR', slug: 'upd-fr', content: '<p>Nouveaux mots</p>' }, ctx())
    expect(renderTipTap((await row(idOf(fr))).content)).toContain('Nouveaux mots')
  })
})

describe('update_content version check', () => {
  it('moves the version on with every write and refuses a stale expectedVersion', async () => {
    const created = await callTool('create_content', { title: 'Versioned', slug: 'versioned', content: '<p>One</p>' }, ctx())
    expect(text(created)).toContain('Version: 1')
    const id = idOf(created)

    const first = await callTool('update_content', { id, expectedVersion: 1, title: 'Versioned two' }, ctx())
    expect(first.isError).toBeFalsy()
    expect(text(first)).toContain('Version: 2')
    expect((await row(id)).version).toBe(2)

    // Someone else saved meanwhile: the caller still holds version 1.
    const stale = await callTool('update_content', { id, expectedVersion: 1, title: 'Overwrite' }, ctx())
    expect(stale.isError).toBe(true)
    expect(text(stale)).toContain('now version 2')
    expect((await row(id)).title).toBe('Versioned two')

    // Without expectedVersion it still saves (older clients), and still moves the version.
    await callTool('update_content', { id, excerpt: 'Short' }, ctx())
    expect((await row(id)).version).toBe(3)
  })
})

describe('Settings an agent can now set', () => {
  it('lists membership tiers and checks tierIds against them', async () => {
    const res = await callTool('list_membership_tiers', {}, ctx())
    const { tiers } = JSON.parse(text(res)) as { tiers: { id: string; onSale: boolean }[] }
    expect(tiers.map(t => t.id)).toEqual(['tier-basic', 'tier-old'])
    expect(tiers.find(t => t.id === 'tier-old')!.onSale).toBe(false)

    const unknown = await callTool('create_content', { title: 'Gated', slug: 'gated', access: 'members', tierIds: ['tier-nope'] }, ctx())
    expect(unknown.isError).toBe(true)
    expect(text(unknown)).toContain('list_membership_tiers')
    const known = await callTool('create_content', { title: 'Gated', slug: 'gated', access: 'members', tierIds: ['tier-basic'] }, ctx())
    expect(((await row(idOf(known))).settings as Record<string, unknown>).access).toBe('tier:tier-basic')
  })

  it('sets the featured image through featuredImage, with alt text', async () => {
    const id = idOf(await callTool('create_content', { title: 'Pic', slug: 'pic', featuredImage: '/_nuxflow/media/site/pic.jpg', featuredImageAlt: 'A red door' }, ctx()))
    const r = await row(id)
    expect(r.ogImage).toBe('/_nuxflow/media/site/pic.jpg')
    expect((r.settings as Record<string, unknown>).featuredImage).toEqual({ alt: 'A red door', focalX: null, focalY: null })

    await callTool('update_content', { id, featuredImage: null }, ctx())
    expect((await row(id)).ogImage).toBeNull()
  })

  it('sets a podcast episode and an intake form, checking both', async () => {
    const id = idOf(await callTool('create_content', { title: 'Ep 1', slug: 'ep-1' }, ctx()))
    const ok = await callTool('update_content', { id, podcast: { audioUrl: 'https://cdn.example.com/ep1.mp3', duration: '45:10', episode: 1 }, intakeFormId: 'form-intake' }, ctx())
    expect(ok.isError).toBeFalsy()
    const settings = (await row(id)).settings as Record<string, unknown>
    expect(settings.podcast).toMatchObject({ audioUrl: 'https://cdn.example.com/ep1.mp3', duration: '45:10', episode: 1, episodeType: 'full' })
    expect(settings.intakeFormId).toBe('form-intake')

    expect((await callTool('update_content', { id, podcast: { audioUrl: 'javascript:alert(1)' } }, ctx())).isError).toBe(true)
    expect((await callTool('update_content', { id, intakeFormId: 'form-other-site' }, ctx())).isError).toBe(true)

    await callTool('update_content', { id, podcast: null, intakeFormId: null }, ctx())
    const cleared = (await row(id)).settings as Record<string, unknown>
    expect(cleared.podcast).toBeUndefined()
    expect(cleared.intakeFormId).toBeUndefined()
  })
})

describe('tools/list annotations', () => {
  it('labels every tool, and every tool that changes something is listed on purpose', () => {
    const tools = listToolDescriptors()
    for (const tool of tools) {
      expect(tool.title, tool.name).toBeTruthy()
      if (tool.annotations.readOnlyHint) continue
      // A new write tool must be added to WRITE_TOOLS (mcp-guidance.ts) with its hints.
      expect(isKnownWriteTool(tool.name), `${tool.name} needs an entry in WRITE_TOOLS`).toBe(true)
    }
    const byName = new Map(tools.map(t => [t.name, t.annotations]))
    expect(byName.get('list_content')).toMatchObject({ readOnlyHint: true })
    expect(byName.get('delete_content')).toMatchObject({ readOnlyHint: false, destructiveHint: true })
    expect(byName.get('create_content')).toMatchObject({ readOnlyHint: false, destructiveHint: false })
    expect(byName.get('upload_media')).toMatchObject({ openWorldHint: true })
    // Reads are named list_/get_/search_; nothing else may claim to be read-only.
    for (const tool of tools) if (tool.annotations.readOnlyHint) expect(isReadToolName(tool.name)).toBe(true)
  })

  it('advertises one-date changes on repeating events', () => {
    const create = listToolDescriptors().find(t => t.name === 'create_content')!
    const props = (create.inputSchema as { properties: Record<string, { properties?: Record<string, unknown> }> }).properties
    expect(props.eventRecurrence!.properties!.overrides).toBeTruthy()
    expect(props.podcast).toBeTruthy()
    expect(props.intakeFormId).toBeTruthy()
  })
})
