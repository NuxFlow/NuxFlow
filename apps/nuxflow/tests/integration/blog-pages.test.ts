/**
 * Integration tests for public blog pages:
 *  - GET /api/public/authors/:id (author profile + paginated posts, tenant-isolated, 404 when no posts)
 *  - GET /api/public/pages/:slug (prevPost, nextPost, relatedPosts, author.id)
 *  - GET /api/public/archives & GET /api/public/posts?year=...&month=... (date archives)
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { contentItems, contentTaxonomyTerms, contentTypes, taxonomies, taxonomyTerms, users } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { default: authorHandler } = await import('../../server/api/public/authors/[id].get')
const { default: pageHandler } = await import('../../server/api/public/pages/[...slug].get')
const { default: postsHandler } = await import('../../server/api/public/posts.get')
const { default: archivesHandler } = await import('../../server/api/public/archives.get')

type Handler = (e: H3Event) => Promise<unknown>

const SITE = 'site-blog-pages'
const OTHER_SITE = 'site-blog-pages-other'
let postTypeId: string
let authorId: string
let otherAuthorId: string
let post1Id: string
let post2Id: string
let post3Id: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'blog.test' })
  await seedSite(db, { id: OTHER_SITE, domain: 'other-blog.test' })

  authorId = await seedUser(db, { name: 'Alice Writer', email: 'alice@blog.test' })
  await db.update(users).set({ bio: 'Writes about coffee.', website: 'https://alice.example.com' }).where(eq(users.id, authorId))
  otherAuthorId = await seedUser(db, { name: 'Bob Silent', email: 'bob@blog.test' })

  postTypeId = ulid()
  await db.insert(contentTypes).values({ id: postTypeId, siteId: SITE, slug: 'post', name: 'Posts', singularName: 'Post' })

  const taxId = ulid()
  await db.insert(taxonomies).values({ id: taxId, siteId: SITE, slug: 'category', name: 'Categories', singularName: 'Category' })
  const termId = ulid()
  await db.insert(taxonomyTerms).values({ id: termId, siteId: SITE, taxonomyId: taxId, slug: 'news', name: 'News' })

  post1Id = ulid()
  post2Id = ulid()
  post3Id = ulid()
  await db.insert(contentItems).values([
    { id: post1Id, siteId: SITE, typeId: postTypeId, authorId, title: 'First Post', slug: 'first-post', status: 'published', visibility: 'public', locale: 'en', publishedAt: '2026-01-10T10:00:00.000Z' },
    { id: post2Id, siteId: SITE, typeId: postTypeId, authorId, title: 'Second Post', slug: 'second-post', status: 'published', visibility: 'public', locale: 'en', publishedAt: '2026-02-15T10:00:00.000Z' },
    { id: post3Id, siteId: SITE, typeId: postTypeId, authorId, title: 'Third Post', slug: 'third-post', status: 'published', visibility: 'public', locale: 'en', publishedAt: '2026-02-20T10:00:00.000Z' },
  ])
  await db.insert(contentTaxonomyTerms).values([
    { contentItemId: post1Id, termId },
    { contentItemId: post2Id, termId },
    { contentItemId: post3Id, termId },
  ])
})

afterAll(teardownTestDb)

function ev(opts: { siteId?: string; params?: Record<string, string>; query?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: opts.siteId ?? SITE,
    params: opts.params,
    query: opts.query,
  }) as unknown as H3Event
}

describe('GET /api/public/authors/:id', () => {
  it('returns author bio and published posts for this site', async () => {
    const res = await (authorHandler as Handler)(ev({ params: { id: authorId } })) as {
      author: { id: string; name: string; bio: string; website: string }
      posts: { slug: string }[]
      total: number
    }
    expect(res.author).toMatchObject({ id: authorId, name: 'Alice Writer', bio: 'Writes about coffee.', website: 'https://alice.example.com' })
    expect(res.total).toBe(3)
    expect(res.posts.map(p => p.slug)).toEqual(['third-post', 'second-post', 'first-post'])
  })

  it('404s for a user with no published posts on this site (or on another site)', async () => {
    await expect((authorHandler as Handler)(ev({ params: { id: otherAuthorId } }))).rejects.toMatchObject({ statusCode: 404 })
    await expect((authorHandler as Handler)(ev({ siteId: OTHER_SITE, params: { id: authorId } }))).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('GET /api/public/pages/:slug — prev/next/related posts', () => {
  it('returns prevPost, nextPost, relatedPosts, and author.id on a blog post', async () => {
    const res = await (pageHandler as Handler)(ev({ params: { slug: 'second-post' } })) as {
      author: { id?: string; name: string } | null
      prevPost: { title: string; path: string } | null
      nextPost: { title: string; path: string } | null
      relatedPosts: { title: string; path: string }[]
    }
    expect(res.author?.id).toBe(authorId)
    expect(res.prevPost).toMatchObject({ title: 'First Post', path: '/first-post' })
    expect(res.nextPost).toMatchObject({ title: 'Third Post', path: '/third-post' })
    expect(res.relatedPosts.map(p => p.title)).toEqual(['Third Post', 'First Post'])
  })
})

describe('Date archives (GET /api/public/archives & /api/public/posts?year=&month=)', () => {
  it('lists archive months newest first with counts and filters posts by year/month', async () => {
    const archives = await (archivesHandler as Handler)(ev()) as { months: { year: number; month: number; count: number }[] }
    expect(archives.months).toEqual([
      { year: 2026, month: 2, count: 2 },
      { year: 2026, month: 1, count: 1 },
    ])

    const feb = await (postsHandler as Handler)(ev({ query: { type: 'post', year: '2026', month: '2' } })) as { posts: { slug: string }[]; total: number }
    expect(feb.total).toBe(2)
    expect(feb.posts.map(p => p.slug)).toEqual(['third-post', 'second-post'])

    const jan = await (postsHandler as Handler)(ev({ query: { type: 'post', year: '2026', month: '1' } })) as { posts: { slug: string }[]; total: number }
    expect(jan.total).toBe(1)
    expect(jan.posts.map(p => p.slug)).toEqual(['first-post'])
  })
})
