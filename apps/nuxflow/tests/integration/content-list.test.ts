/**
 * Admin → Content's list (audit 2026-11-22, theme G): search by title/slug, status filter,
 * sort and author names on GET /api/v1/content, and Duplicate (POST { duplicateOf }).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { contentItems, contentTaxonomyTerms, taxonomies, taxonomyTerms } from '@nuxflow/db/schema'
import { ulid } from 'ulid'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { default: listHandler } = await import('../../server/api/v1/content/index.get')
const { default: createHandler } = await import('../../server/api/v1/content/index.post')

const SITE = 'site-content-list'
let editorId: string
let sourceId: string
let termId: string
type Handler = (e: H3Event) => Promise<unknown>
interface ListItem { id: string; title: string; slug: string; status: string; authorName?: string | null }

function editorEvent(opts: { query?: Record<string, string>; body?: unknown; method?: string } = {}) {
  return createMockEvent({
    siteId: SITE,
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    session: { user: { id: editorId, name: 'Eve Editor', email: 'eve@list.test' } },
    query: opts.query,
    body: opts.body,
  }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'content-list.localhost' })
  editorId = await seedUser(db, { name: 'Eve Editor', email: 'eve@list.test' })
  await seedRole(db, editorId, SITE, 'editor')
  const typeId = await seedContentType(db, SITE, { slug: 'post', name: 'Posts', singularName: 'Post' })
  sourceId = await seedContentItem(db, SITE, typeId, { title: 'Spring recipes', slug: 'spring-recipes', status: 'published', authorId: editorId, seoTitle: 'Spring SEO', publishedAt: '2026-03-01 10:00:00' })
  await seedContentItem(db, SITE, typeId, { title: 'Autumn walks', slug: 'autumn-walks', status: 'draft', authorId: editorId })
  await seedContentItem(db, SITE, typeId, { title: 'Bread basics', slug: 'bread', status: 'review' })
  const taxId = ulid()
  termId = ulid()
  await db.insert(taxonomies).values({ id: taxId, siteId: SITE, slug: 'topic', name: 'Topic' })
  await db.insert(taxonomyTerms).values({ id: termId, taxonomyId: taxId, slug: 'food', name: 'Food' })
  await db.insert(contentTaxonomyTerms).values({ contentItemId: sourceId, termId })
})
afterAll(teardownTestDb)

async function list(query: Record<string, string>) {
  return await (listHandler as Handler)(editorEvent({ query: { type: 'post', ...query } })) as { items: ListItem[]; total: number }
}

describe('GET /api/v1/content for the team', () => {
  it('lists every type with type=all, naming each item\'s type', async () => {
    const db = getCurrentTestDb()
    const pageType = await seedContentType(db, SITE, { slug: 'page', name: 'Pages', singularName: 'Page' })
    await seedContentItem(db, SITE, pageType, { title: 'About us', slug: 'about-us', status: 'draft' })
    const all = await (listHandler as Handler)(editorEvent({ query: { type: 'all', sort: 'title' } })) as { items: (ListItem & { typeSlug?: string; typeName?: string })[]; total: number; type: { slug: string } }
    expect(all.type.slug).toBe('all')
    expect(all.total).toBe(4)
    expect(all.items.find(i => i.slug === 'about-us')).toMatchObject({ typeSlug: 'page', typeName: 'Page' })
    expect(all.items.find(i => i.slug === 'bread')).toMatchObject({ typeSlug: 'post', typeName: 'Post' })
    await db.delete(contentItems).where(and(eq(contentItems.siteId, SITE), eq(contentItems.slug, 'about-us')))
  })

  it('finds items by title or address', async () => {
    expect((await list({ q: 'recipe' })).items.map(i => i.slug)).toEqual(['spring-recipes'])
    expect((await list({ q: 'bread' })).items.map(i => i.title)).toEqual(['Bread basics'])
    // LIKE wildcards typed in are literal, not "match anything".
    expect((await list({ q: '%' })).total).toBe(0)
  })

  it('filters by status, sorts by title, and names the author', async () => {
    expect((await list({ status: 'review' })).items.map(i => i.slug)).toEqual(['bread'])
    const byTitle = await list({ sort: 'title' })
    expect(byTitle.items.map(i => i.title)).toEqual(['Autumn walks', 'Bread basics', 'Spring recipes'])
    expect(byTitle.total).toBe(3)
    expect(byTitle.items.find(i => i.slug === 'autumn-walks')?.authorName).toBe('Eve Editor')
    expect(byTitle.items.find(i => i.slug === 'bread')?.authorName).toBeNull()
  })

  it('filters by author and lists who wrote these for the Author filter', async () => {
    const mine = await list({ author: editorId })
    expect(mine.items.map(i => i.slug).sort()).toEqual(['autumn-walks', 'spring-recipes'])
    // The choices stay the same whichever author is picked (page 1 only).
    const res = await list({ author: editorId }) as unknown as { authors?: Array<{ id: string; name: string }> }
    expect(res.authors).toEqual([{ id: editorId, name: 'Eve Editor' }])
    const page2 = await list({ page: '2', limit: '1' }) as unknown as { authors?: unknown }
    expect(page2.authors).toBeUndefined()
  })
})

describe('GET /api/v1/content?seo=1 (SEO bulk edit)', () => {
  it('adds each item search title, description and robots only when asked', async () => {
    const plain = await list({ q: 'recipe' }) as unknown as { items: Array<Record<string, unknown>> }
    expect(plain.items[0]).not.toHaveProperty('seoTitle')
    const withSeo = await list({ q: 'recipe', seo: '1' }) as unknown as { items: Array<Record<string, unknown>> }
    expect(withSeo.items[0]).toMatchObject({ seoTitle: 'Spring SEO', seoDescription: null, metaRobots: null })
  })
})

describe('POST /api/v1/content { duplicateOf }', () => {
  it('makes a draft copy with its terms at a free address, owned by whoever copied it', async () => {
    const db = getCurrentTestDb()
    const first = await (createHandler as Handler)(editorEvent({ body: { duplicateOf: sourceId } })) as { id: string; slug: string }
    const second = await (createHandler as Handler)(editorEvent({ body: { duplicateOf: sourceId } })) as { id: string; slug: string }
    expect(first.slug).toBe('spring-recipes-copy')
    expect(second.slug).toBe('spring-recipes-copy-2')

    const copy = await db.query.contentItems.findFirst({ where: and(eq(contentItems.id, first.id), eq(contentItems.siteId, SITE)) })
    expect(copy).toMatchObject({ title: 'Spring recipes (copy)', status: 'draft', seoTitle: 'Spring SEO', publishedAt: null, authorId: editorId, version: 1 })
    const terms = await db.query.contentTaxonomyTerms.findMany({ where: eq(contentTaxonomyTerms.contentItemId, first.id) })
    expect(terms.map(t => t.termId)).toEqual([termId])
  })

  it('refuses an item from another site', async () => {
    const db = getCurrentTestDb()
    await seedSite(db, { id: 'site-content-list-other', domain: 'other-list.localhost' })
    const otherType = await seedContentType(db, 'site-content-list-other', { slug: 'post', name: 'Posts', singularName: 'Post' })
    const foreign = await seedContentItem(db, 'site-content-list-other', otherType, { slug: 'theirs' })
    await expect((createHandler as Handler)(editorEvent({ body: { duplicateOf: foreign } }))).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('GET /api/v1/content public addresses (audit B12)', () => {
  it("gives each item its public path, a translation's under its language and original's slug", async () => {
    const db = getCurrentTestDb()
    const typeId = (await db.query.contentItems.findFirst({ where: eq(contentItems.id, sourceId) }))!.typeId
    await seedContentItem(db, SITE, typeId, { title: 'Recetas', slug: 'spring-recipes-es', status: 'published', locale: 'es', sourceItemId: sourceId })
    const es = await list({ locale: 'es' }) as unknown as { items: Array<ListItem & { path: string }> }
    expect(es.items.map(i => i.path)).toEqual(['/es/spring-recipes'])
    const en = await list({ locale: 'en', q: 'spring' }) as unknown as { items: Array<ListItem & { path: string }> }
    expect(en.items.find(i => i.slug === 'spring-recipes')?.path).toBe('/spring-recipes')
  })
})
