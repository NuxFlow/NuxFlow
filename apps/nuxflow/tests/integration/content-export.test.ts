import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { strFromU8, unzipSync } from 'fflate'
import { eq } from 'drizzle-orm'
import { auditLogs, contentItems, contentTypes } from '@nuxflow/db/schema'
import { ulid } from 'ulid'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { default: exportHandler } = await import('../../server/api/v1/export/content.get')

const SITE = 'site-export-01'
let adminId: string
let editorId: string
let pageTypeId: string
let postTypeId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()

  await seedSite(db, { id: SITE, domain: 'export.localhost' })
  adminId = await seedUser(db, { email: 'admin@export.test', name: 'Admin' })
  editorId = await seedUser(db, { email: 'editor@export.test', name: 'Editor' })
  await seedRole(db, adminId, SITE, 'admin')
  await seedRole(db, editorId, SITE, 'editor')

  pageTypeId = ulid()
  postTypeId = ulid()
  await db.insert(contentTypes).values([
    { id: pageTypeId, siteId: SITE, slug: 'page', name: 'Pages', singularName: 'Page', isBuiltIn: true },
    { id: postTypeId, siteId: SITE, slug: 'post', name: 'Posts', singularName: 'Post', isBuiltIn: true },
  ])

  await db.insert(contentItems).values([
    {
      id: ulid(),
      siteId: SITE,
      typeId: pageTypeId,
      authorId: adminId,
      slug: 'about',
      title: 'About Us',
      status: 'published',
      visibility: 'password',
      locale: 'en',
      excerpt: 'Who we are',
      seoTitle: 'About Us | Site',
      seoDescription: 'Learn more about our team',
      previewToken: 'secret-preview-token-123',
      previewTokenExpiresAt: '2030-01-01T00:00:00Z',
      settings: { access: 'password', passwordHash: 'pbkdf2$secret-hash', showTitle: true },
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello from About.' }] }],
      },
    },
    {
      id: ulid(),
      siteId: SITE,
      typeId: postTypeId,
      authorId: adminId,
      slug: 'launch-day',
      title: '=HYPERLINK("https://evil.test","Launch")',
      status: 'published',
      visibility: 'public',
      locale: 'fr',
      excerpt: 'Big launch news',
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'We launched today!' }] }],
      },
    },
  ])
})

afterAll(teardownTestDb)

type Handler = (e: H3Event) => Promise<unknown>

function adminEvent(query: Record<string, string> = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: adminId, name: 'Admin', email: 'admin@export.test' } },
    query,
  }) as unknown as H3Event
}

function editorEvent(query: Record<string, string> = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: editorId, name: 'Editor', email: 'editor@export.test' } },
    query,
  }) as unknown as H3Event
}

describe('GET /api/v1/export/content', () => {
  it('requires admin role', async () => {
    await expect((exportHandler as Handler)(editorEvent())).rejects.toMatchObject({ statusCode: 403 })
  })

  it('exports JSON without previewToken or passwordHash and records an audit entry', async () => {
    const raw = await (exportHandler as Handler)(adminEvent({ format: 'json' })) as string
    const rows = JSON.parse(raw) as Array<Record<string, unknown>>
    expect(rows).toHaveLength(2)

    const about = rows.find(r => r.slug === 'about')!
    expect(about.contentType).toBe('page')
    expect(about).not.toHaveProperty('previewToken')
    expect(about).not.toHaveProperty('previewTokenExpiresAt')
    expect(about.settings).toEqual({ access: 'password', showTitle: true })

    const logs = await getCurrentTestDb().select().from(auditLogs).where(eq(auditLogs.siteId, SITE))
    expect(logs.some(l => l.action === 'export' && l.resource === 'content')).toBe(true)
  })

  it('filters by content type slug when ?type= is given', async () => {
    const raw = await (exportHandler as Handler)(adminEvent({ format: 'json', type: 'post' })) as string
    const rows = JSON.parse(raw) as Array<Record<string, unknown>>
    expect(rows).toHaveLength(1)
    expect(rows[0]!.slug).toBe('launch-day')
    expect(rows[0]!.contentType).toBe('post')
  })

  it('exports enriched CSV with formula neutralization', async () => {
    const csv = await (exportHandler as Handler)(adminEvent({ format: 'csv' })) as string
    const lines = csv.split('\n')
    expect(lines[0]).toBe('id,type,title,slug,status,visibility,locale,excerpt,seoTitle,seoDescription,publishedAt,createdAt,updatedAt')
    expect(lines).toHaveLength(3)
    expect(csv).toContain('"\'=HYPERLINK(""https://evil.test"",""Launch"")"')
    expect(csv).toContain('"About Us | Site"')
    expect(csv).toContain('"Learn more about our team"')
  })

  it('exports a Markdown ZIP with frontmatter and converted content', async () => {
    const stream = await (exportHandler as Handler)(adminEvent({ format: 'markdown' })) as ReadableStream<Uint8Array>
    expect(stream).toBeInstanceOf(ReadableStream)
    const archive = new Uint8Array(await new Response(stream).arrayBuffer())
    const files = unzipSync(archive)
    expect(Object.keys(files).sort()).toEqual(['page/about.md', 'post/launch-day.fr.md'])

    const aboutMd = strFromU8(files['page/about.md']!)
    expect(aboutMd).toContain('title: "About Us"')
    expect(aboutMd).toContain('url: "/about"')
    expect(aboutMd).toContain('Hello from About.')

    const postMd = strFromU8(files['post/launch-day.fr.md']!)
    expect(postMd).toContain('language: "fr"')
    expect(postMd).toContain('We launched today!')
  })
})
