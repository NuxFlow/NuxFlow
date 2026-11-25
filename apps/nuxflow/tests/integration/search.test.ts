/**
 * Integration tests for GET /api/v1/search and the search_index sync triggers
 * added in migrations/0001_search.sql. The FTS5 index has no application-level
 * indexing code — it's maintained entirely by SQLite triggers on content_items, so
 * these tests exercise the triggers indirectly via ordinary content writes.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { contentItems } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedContentType, seedContentItem } from '../helpers/seed'
import handler from '../../server/api/v1/search.get'
import { extractContentSearchText, syncSearchIndex } from '../../server/utils/search'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

// rate-limit.ts calls useDb() as a bare Nitro auto-import (no explicit import statement),
// which isn't available in this Vitest environment — mock it out like every other
// integration test covering a rate-limited route (see ai-routes.test.ts, webhooks.test.ts).
// search.get.ts previously had no rate limit at all; one was added after an audit found
// this unauthenticated, D1-hitting route was the only public endpoint without one.
vi.mock('../../server/utils/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(undefined),
}))

const SITE = 'site-search-01'
let typeId: string

type HandlerFn = (e: H3Event) => Promise<{ results: unknown[] }>

function mkEvent(q: string) {
  return createMockEvent({ siteId: SITE, query: { q } }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'search.localhost' })
  typeId = await seedContentType(db, SITE)
})

afterAll(teardownTestDb)

describe('search_index triggers', () => {
  it('indexes a published, public item on insert', async () => {
    const db = getCurrentTestDb()
    await seedContentItem(db, SITE, typeId, {
      title: 'Growing Tomatoes on the Edge',
      excerpt: 'A guide to greenhouse cultivation.',
      status: 'published',
      visibility: 'public',
    })

    const result = await (handler as HandlerFn)(mkEvent('tomatoes'))
    expect(result.results).toHaveLength(1)
    expect((result.results[0] as { title: string }).title).toBe('Growing Tomatoes on the Edge')
  })

  it('falls back to the SEO description when the excerpt is blank, not only when it is missing', async () => {
    const db = getCurrentTestDb()
    await seedContentItem(db, SITE, typeId, {
      title: 'Kitchen notes',
      excerpt: '',
      seoDescription: 'Sourdough starter feeding schedule',
      status: 'published',
      visibility: 'public',
    })
    const result = await (handler as HandlerFn)(mkEvent('sourdough'))
    expect((result.results as { title: string }[]).map(r => r.title)).toContain('Kitchen notes')
  })

  it('does not index draft or private items', async () => {
    const db = getCurrentTestDb()
    await seedContentItem(db, SITE, typeId, {
      title: 'Unpublished Zucchini Notes',
      status: 'draft',
      visibility: 'public',
    })
    await seedContentItem(db, SITE, typeId, {
      title: 'Private Zucchini Notes',
      status: 'published',
      visibility: 'private',
    })

    const result = await (handler as HandlerFn)(mkEvent('zucchini'))
    expect(result.results).toHaveLength(0)
  })

  it('removes an item from the index when it is unpublished', async () => {
    const db = getCurrentTestDb()
    const id = await seedContentItem(db, SITE, typeId, {
      title: 'Seasonal Pumpkin Roundup',
      status: 'published',
      visibility: 'public',
    })

    expect((await (handler as HandlerFn)(mkEvent('pumpkin'))).results).toHaveLength(1)

    await db.update(contentItems).set({ status: 'draft' }).where(eq(contentItems.id, id))

    expect((await (handler as HandlerFn)(mkEvent('pumpkin'))).results).toHaveLength(0)
  })

  it('removes an item from the index when it is deleted', async () => {
    const db = getCurrentTestDb()
    const id = await seedContentItem(db, SITE, typeId, {
      title: 'Basil Companion Planting',
      status: 'published',
      visibility: 'public',
    })

    expect((await (handler as HandlerFn)(mkEvent('basil'))).results).toHaveLength(1)

    await db.delete(contentItems).where(eq(contentItems.id, id))

    expect((await (handler as HandlerFn)(mkEvent('basil'))).results).toHaveLength(0)
  })
})

describe('GET /api/v1/search', () => {
  it('returns an empty result set for a query shorter than 2 characters', async () => {
    const result = await (handler as HandlerFn)(mkEvent('a'))
    expect(result.results).toEqual([])
  })

  it('splits the excerpt into text segments rather than returning raw HTML', async () => {
    const db = getCurrentTestDb()
    await seedContentItem(db, SITE, typeId, {
      title: 'Carrot Growing Guide',
      excerpt: 'Everything about growing carrots in raised beds.',
      status: 'published',
      visibility: 'public',
    })

    const result = await (handler as HandlerFn)(mkEvent('carrots'))
    expect(result.results).toHaveLength(1)
    const segments = (result.results[0] as { excerptSegments: { text: string; highlighted: boolean }[] }).excerptSegments
    expect(segments.some(s => s.highlighted && s.text.toLowerCase().includes('carrot'))).toBe(true)
    // No segment should still contain a raw <mark> tag — it must have been parsed
    // out into the `highlighted` flag, not left in the text.
    expect(segments.every(s => !s.text.includes('<mark>') && !s.text.includes('</mark>'))).toBe(true)
  })

  it('preserves HTML-like content in an excerpt as literal text, not markup (stored XSS regression guard)', async () => {
    const db = getCurrentTestDb()
    await seedContentItem(db, SITE, typeId, {
      title: 'Radish Notes',
      excerpt: '<img src=x onerror=alert(1)> radish planting tips',
      status: 'published',
      visibility: 'public',
    })

    const result = await (handler as HandlerFn)(mkEvent('radish'))
    expect(result.results).toHaveLength(1)
    const segments = (result.results[0] as { excerptSegments: { text: string; highlighted: boolean }[] }).excerptSegments
    // The malicious markup must survive as inert text data somewhere in the
    // segments — proving it was never treated as HTML server-side — and the
    // frontend renders segments with {{ }} interpolation, never v-html.
    const joined = segments.map(s => s.text).join('')
    expect(joined).toContain('<img src=x onerror=alert(1)>')
  })

  it('answers a query with no Latin letters instead of failing', async () => {
    const db = getCurrentTestDb()
    await seedContentItem(db, SITE, typeId, { title: 'Привет из сада' })

    expect((await (handler as HandlerFn)(mkEvent('Привет'))).results).toHaveLength(1)
    expect((await (handler as HandlerFn)(mkEvent('日本語'))).results).toEqual([])
  })

  it('matches regardless of accents and case', async () => {
    const db = getCurrentTestDb()
    await seedContentItem(db, SITE, typeId, { title: 'Crème brûlée basics' })

    expect((await (handler as HandlerFn)(mkEvent('creme'))).results).toHaveLength(1)
    expect((await (handler as HandlerFn)(mkEvent('CRÈME'))).results).toHaveLength(1)
  })

  it('treats FTS5 syntax typed by a visitor as plain words', async () => {
    for (const q of ['"unbalanced', 'NEAR(', 'AND OR NOT', '***', 'title:x']) {
      await expect((handler as HandlerFn)(mkEvent(q))).resolves.toHaveProperty('results')
    }
  })

  it('links translations and the homepage at their public paths', async () => {
    const db = getCurrentTestDb()
    const original = await seedContentItem(db, SITE, typeId, { title: 'Orchard diary', slug: 'orchard' })
    await seedContentItem(db, SITE, typeId, { title: 'Diario del huerto orchard', slug: 'orchard-es', locale: 'es', sourceItemId: original })
    await seedContentItem(db, SITE, typeId, { title: 'Welcome orchard', slug: 'home' })

    const result = await (handler as HandlerFn)(mkEvent('orchard')) as { results: { title: string; path: string | null }[] }
    const paths = Object.fromEntries(result.results.map(r => [r.title, r.path]))
    expect(paths).toEqual({
      'Orchard diary': '/orchard',
      'Diario del huerto orchard': '/es/orchard',
      'Welcome orchard': '/',
    })
  })

  it('indexes full TipTap and Canvas body text, supports pagination, and filters by type and language', async () => {
    const db = getCurrentTestDb()
    const postTypeId = await seedContentType(db, SITE, { slug: 'post', name: 'Post' })

    const tipTapDoc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Deep composting with biochar and kelp meal.' }] }],
    }
    const canvasDoc = {
      type: 'canvas',
      blocks: [
        { id: 'b1', type: 'canvas-hero', props: { heading: 'Biochar Workshop', subtitle: 'Hands-on soil health', backgroundImage: 'https://example.com/bg.jpg' } },
      ],
    }

    expect(extractContentSearchText(canvasDoc)).toContain('Biochar Workshop')
    expect(extractContentSearchText(canvasDoc)).not.toContain('https://example.com/bg.jpg')

    const p1 = await seedContentItem(db, SITE, postTypeId, { title: 'Post One', slug: 'biochar-post', locale: 'en', excerpt: '' })
    await syncSearchIndex(db, { id: p1, siteId: SITE, title: 'Post One', content: tipTapDoc, status: 'published', visibility: 'public' })

    const p2 = await seedContentItem(db, SITE, typeId, { title: 'Page Two', slug: 'biochar-page', locale: 'fr', excerpt: '' })
    await syncSearchIndex(db, { id: p2, siteId: SITE, title: 'Page Two', content: canvasDoc, status: 'published', visibility: 'public' })

    const all = await (handler as HandlerFn)(createMockEvent({ siteId: SITE, query: { q: 'biochar', limit: '1', page: '1' } }) as unknown as H3Event) as {
      results: { id: string }[]; total: number; hasMore: boolean; page: number
    }
    expect(all.total).toBe(2)
    expect(all.results).toHaveLength(1)
    expect(all.hasMore).toBe(true)

    const page2 = await (handler as HandlerFn)(createMockEvent({ siteId: SITE, query: { q: 'biochar', limit: '1', page: '2' } }) as unknown as H3Event) as {
      results: { id: string }[]; hasMore: boolean
    }
    expect(page2.results).toHaveLength(1)
    expect(page2.results[0]!.id).not.toBe(all.results[0]!.id)
    expect(page2.hasMore).toBe(false)

    const postsOnly = await (handler as HandlerFn)(createMockEvent({ siteId: SITE, query: { q: 'biochar', type: 'post' } }) as unknown as H3Event) as {
      results: { id: string; typeSlug: string }[]; total: number
    }
    expect(postsOnly.total).toBe(1)
    expect(postsOnly.results[0]).toMatchObject({ id: p1, typeSlug: 'post' })

    const frenchOnly = await (handler as HandlerFn)(createMockEvent({ siteId: SITE, query: { q: 'biochar', locale: 'fr' } }) as unknown as H3Event) as {
      results: { id: string; locale: string }[]; total: number
    }
    expect(frenchOnly.total).toBe(1)
    expect(frenchOnly.results[0]).toMatchObject({ id: p2, locale: 'fr' })
  })
})
