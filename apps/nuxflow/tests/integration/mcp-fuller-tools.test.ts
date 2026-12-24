/**
 * Integration tests for expanded MCP content, media, taxonomy, revision, and translation tools.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { contentItems, contentRevisions, contentTypes, media, taxonomies, taxonomyTerms } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

vi.mock('../../server/utils/media-providers/storage-delete', () => ({
  deleteStoredMedia: vi.fn().mockResolvedValue(true),
}))

const { callTool } = await import('../../server/utils/mcp-tools')

const SITE = 'site-mcp-fuller'
let editorId: string

function ctx() {
  const event = createMockEvent({
    siteId: SITE,
    session: { user: { id: editorId, name: 'Editor', email: 'ed@mcp.test' } },
  }) as unknown as H3Event
  event.context.apiKeyUserId = editorId
  event.context.apiKeyRole = 'editor'
  event.context.apiKeyScopes = ['read:content', 'write:content']
  return { event, db: getCurrentTestDb(), siteId: SITE, apiKeyUserId: editorId, apiKeyRole: 'editor' as const }
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'mcp-fuller.test', locale: 'en' })
  editorId = await seedUser(db, { name: 'Editor', email: 'ed@mcp.test' })
  await seedRole(db, editorId, SITE, 'editor')

  await db.insert(contentTypes).values([
    { id: 'ct-page', siteId: SITE, slug: 'page', name: 'Pages', singularName: 'Page', isBuiltIn: true },
    {
      id: 'ct-portfolio',
      siteId: SITE,
      slug: 'portfolio',
      name: 'Portfolio',
      singularName: 'Project',
      isBuiltIn: false,
      schema: { fields: [{ key: 'client', label: 'Client', type: 'text' }] },
    },
  ])
  await db.insert(taxonomies).values({
    id: 'tax-cat',
    siteId: SITE,
    slug: 'category',
    name: 'Categories',
    isHierarchical: true,
  })
})

afterAll(teardownTestDb)

describe('Expanded MCP content tools', () => {
  it('lists all content types including custom types and custom field definitions', async () => {
    const res = await callTool('list_content_types', {}, ctx())
    expect(res.isError).toBeFalsy()
    const types = JSON.parse(res.content[0]!.text) as Array<{ slug: string; fields: Array<{ key: string }> }>
    const portfolio = types.find(t => t.slug === 'portfolio')
    expect(portfolio?.fields).toEqual([{ key: 'client', label: 'Client', type: 'text' }])
  })

  it('creates and updates custom type content with excerpt, SEO, featured image, access, custom fields, and locale, then pages list_content', async () => {
    const created = await callTool('create_content', {
      type: 'portfolio',
      title: 'Acme Redesign',
      slug: 'acme-redesign',
      status: 'published',
      excerpt: 'Brand refresh for Acme',
      seoTitle: 'Acme Case Study',
      seoDescription: 'How we redesigned Acme',
      ogImage: 'https://cdn.example.com/acme-og.jpg',
      featuredImage: 'https://cdn.example.com/acme-hero.jpg',
      featuredImageAlt: 'The new Acme shop front',
      access: 'members',
      fields: { client: 'Acme Corp' },
      locale: 'en',
    }, ctx())
    expect(created.isError).toBeFalsy()
    const id = created.content[0]!.text.match(/ID:\s*(\S+)/)![1]!

    const fetched = await callTool('get_content', { id }, ctx())
    const item = JSON.parse(fetched.content[0]!.text) as Record<string, unknown>
    expect(item.excerpt).toBe('Brand refresh for Acme')
    expect(item.seoTitle).toBe('Acme Case Study')
    expect(item.ogImage).toBe('https://cdn.example.com/acme-og.jpg')
    expect(item.visibility).toBe('members')
    expect(item.fields).toEqual({ client: 'Acme Corp' })
    // featuredImage is another name for ogImage (sent too, so it wins); the settings keep
    // the image's alt text the way the editor does, never a URL nothing reads.
    expect((item.settings as Record<string, unknown>).featuredImage).toEqual({ alt: 'The new Acme shop front', focalX: null, focalY: null })

    // Create a second item and test list_content paging on custom type
    await callTool('create_content', { type: 'portfolio', title: 'Beta Launch', slug: 'beta-launch', status: 'draft' }, ctx())
    const page1 = JSON.parse((await callTool('list_content', { type: 'portfolio', limit: 1, offset: 0 }, ctx())).content[0]!.text) as Array<{ slug: string }>
    const page2 = JSON.parse((await callTool('list_content', { type: 'portfolio', limit: 1, offset: 1 }, ctx())).content[0]!.text) as Array<{ slug: string }>
    expect(page1).toHaveLength(1)
    expect(page2).toHaveLength(1)
    expect(page1[0]!.slug).not.toBe(page2[0]!.slug)

    // Update excerpt + access back to public
    const updated = await callTool('update_content', { id, excerpt: 'Updated summary', access: 'public', fields: { client: 'Acme Global' }, target: 'live' }, ctx())
    expect(updated.isError).toBeFalsy()
    const afterUpdate = JSON.parse((await callTool('get_content', { id }, ctx())).content[0]!.text) as Record<string, unknown>
    expect(afterUpdate.excerpt).toBe('Updated summary')
    expect(afterUpdate.visibility).toBe('public')
    expect(afterUpdate.fields).toEqual({ client: 'Acme Global' })

    // Create translation linked to source item
    const translated = await callTool('create_translation', {
      sourceId: id,
      locale: 'fr',
      title: 'Refonte Acme',
      slug: 'refonte-acme',
    }, ctx())
    expect(translated.isError).toBeFalsy()
    const frId = translated.content[0]!.text.match(/ID:\s*(\S+)/)![1]!
    const frRow = await getCurrentTestDb().query.contentItems.findFirst({ where: eq(contentItems.id, frId) })
    expect(frRow?.locale).toBe('fr')
    expect(frRow?.sourceItemId).toBe(id)

    // List revisions
    await getCurrentTestDb().insert(contentRevisions).values({
      id: 'rev-1',
      itemId: id,
      title: 'Acme Redesign',
      content: '',
      authorId: editorId,
      summary: 'Initial milestone',
      kind: 'milestone',
    })
    const revs = JSON.parse((await callTool('list_revisions', { id }, ctx())).content[0]!.text) as Array<{ id: string; summary: string }>
    expect(revs).toHaveLength(1)
    expect(revs[0]!.summary).toBe('Initial milestone')
  })

  it('creates, updates, and deletes taxonomy terms', async () => {
    const created = await callTool('create_term', { taxonomy: 'category', name: 'News' }, ctx())
    expect(created.isError).toBeFalsy()

    const updated = await callTool('update_term', { taxonomy: 'category', slug: 'news', name: 'Announcements', newSlug: 'announcements', description: 'Latest updates' }, ctx())
    expect(updated.isError).toBeFalsy()
    const parsed = JSON.parse(updated.content[0]!.text) as { path: string; name: string }
    expect(parsed.path).toBe('category/announcements')
    expect(parsed.name).toBe('Announcements')

    const deleted = await callTool('delete_term', { taxonomy: 'category', slug: 'announcements' }, ctx())
    expect(deleted.isError).toBeFalsy()
    const remaining = await getCurrentTestDb().query.taxonomyTerms.findFirst({ where: eq(taxonomyTerms.slug, 'announcements') })
    expect(remaining).toBeUndefined()
  })

  it('deletes unused media via delete_media', async () => {
    const db = getCurrentTestDb()
    await db.insert(media).values({
      id: 'med-del-1',
      siteId: SITE,
      filename: 'temp.png',
      originalName: 'temp.png',
      mimeType: 'image/png',
      size: 128,
      url: '/media/temp.png',
      storageProvider: 'r2',
      storageKey: `${SITE}/temp.png`,
    })
    const res = await callTool('delete_media', { id: 'med-del-1' }, ctx())
    expect(res.isError).toBeFalsy()
    expect(await db.query.media.findFirst({ where: eq(media.id, 'med-del-1') })).toBeUndefined()
  })

  it('persists settings.access = tier:<id> when tierIds is passed to create_content/update_content', async () => {
    const db = getCurrentTestDb()
    const { membershipTiers } = await import('@nuxflow/db/schema')
    const tierId = 'tier-mcp-1'
    await db.insert(membershipTiers).values({
      id: tierId,
      siteId: SITE,
      name: 'Gold',
      price: 1500,
      currency: 'usd',
      interval: 'month',
      isActive: true,
    })

    const created = await callTool('create_content', {
      type: 'portfolio',
      title: 'VIP Study',
      slug: 'vip-study',
      status: 'published',
      access: 'members',
      tierIds: [tierId],
    }, ctx())
    expect(created.isError).toBeFalsy()
    const id = created.content[0]!.text.match(/ID:\s*(\S+)/)![1]!
    const row = await db.query.contentItems.findFirst({ where: eq(contentItems.id, id) })
    expect((row?.settings as Record<string, unknown>)?.access).toBe(`tier:${tierId}`)
  })
})
