import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { comments, contentItems, contentTypes, menus, taxonomyTerms } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedContentType, seedRole, seedSite, seedUser } from '../helpers/seed'
import termsHandler from '../../server/api/v1/import/wordpress/terms.post'
import itemsHandler from '../../server/api/v1/import/wordpress/items.post'
import extrasHandler from '../../server/api/v1/import/wordpress/extras.post'
import { clearRedirectCache, findRedirect } from '../../server/utils/redirect-cache'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const SITE = 'site-wp-full-01'
let adminId: string
let authorId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'wp-full.localhost' })
  adminId = await seedUser(db, { name: 'Admin', email: 'admin@wp-full.test' })
  await seedRole(db, adminId, SITE, 'admin')
  authorId = await seedUser(db, { name: 'Alice Writer', email: 'alice@wp-full.test' })
  await seedRole(db, authorId, SITE, 'author')
  await seedContentType(db, SITE, { slug: 'page', name: 'Pages' })
  await seedContentType(db, SITE, { slug: 'post', name: 'Posts' })
})

afterAll(async () => {
  await teardownTestDb()
})

function adminEvent(opts: Parameters<typeof createMockEvent>[0] = {}): H3Event {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: adminId, email: 'admin@wp-full.test', name: 'Admin' } },
    ...opts,
  })
}

describe('fuller WordPress import (integration)', () => {
  it('imports term descriptions, CPTs, matched authors, SEO, custom fields, passwords, threaded comments, menus, and 301 redirects (including ?p=123)', async () => {
    const db = getCurrentTestDb()
    const importId = 'wp-full-run-1'

    // 1. Term with description
    const termsRes = await termsHandler(adminEvent({
      method: 'POST',
      body: {
        importId,
        taxonomy: 'category',
        terms: [{ slug: 'news', name: 'News', description: 'All company news' }],
      },
    })) as { ids: Record<string, string> }
    const [catRow] = await db.select().from(taxonomyTerms).where(eq(taxonomyTerms.id, termsRes.ids.news!))
    expect(catRow?.description).toBe('All company news')

    // 2. Items: CPT + author match + SEO + custom fields + password + threaded comments
    const itemsRes = await itemsHandler(adminEvent({
      method: 'POST',
      body: {
        importId,
        items: [
          {
            slug: 'hello-world',
            title: 'Hello World',
            status: 'published',
            visibility: 'password',
            password: 'secret-password',
            postType: 'portfolio',
            content: '<p>Case study</p>',
            excerpt: 'Summary',
            publishedAt: '2024-05-12T10:00:00.000Z',
            ogImage: null,
            authorEmail: 'alice@wp-full.test',
            seoTitle: 'Custom SEO Title',
            seoDescription: 'Custom SEO Desc',
            focusKeyword: 'case study',
            fields: { client: 'Acme', year: 2024 },
            comments: [
              { id: 'c1', parentId: null, author: 'Bob', authorEmail: 'bob@example.com', content: 'Nice!', status: 'approved' },
              { id: 'c2', parentId: 'c1', author: 'Alice', authorEmail: 'alice@wp-full.test', content: 'Thanks!', status: 'approved' },
            ],
            termIds: [termsRes.ids.news!],
          },
        ],
      },
    })) as { imported: number; commentsImported: number; customTypesCreated: number }

    expect(itemsRes.imported).toBe(1)
    expect(itemsRes.commentsImported).toBe(2)
    expect(itemsRes.customTypesCreated).toBe(1)

    const [cpt] = await db.select().from(contentTypes).where(and(eq(contentTypes.siteId, SITE), eq(contentTypes.slug, 'portfolio')))
    expect(cpt?.name).toBe('Portfolios')

    const [item] = await db.select().from(contentItems).where(and(eq(contentItems.siteId, SITE), eq(contentItems.slug, 'hello-world')))
    expect(item?.authorId).toBe(authorId)
    expect(item?.typeId).toBe(cpt?.id)
    expect(item?.seoTitle).toBe('Custom SEO Title')
    expect(item?.visibility).toBe('password')
    expect(typeof (item?.settings as Record<string, unknown> | null)?.passwordHash).toBe('string')
    expect(item?.fields).toEqual({ client: 'Acme', year: 2024 })

    const itemComments = await db.select().from(comments).where(eq(comments.itemId, item!.id))
    expect(itemComments).toHaveLength(2)
    const reply = itemComments.find(c => c.guestName === 'Alice')
    const parent = itemComments.find(c => c.guestName === 'Bob')
    expect(reply?.parentId).toBe(parent?.id)

    // 3. Extras: 301 redirects (/YYYY/MM/DD/slug & /?p=42) + navigation menu
    const extrasRes = await extrasHandler(adminEvent({
      method: 'POST',
      body: {
        importId,
        redirects: [
          { from: '/2024/05/12/hello-world', to: '/hello-world' },
          { from: '/?p=42', to: '/hello-world' },
        ],
        menus: [
          { name: 'Main Menu', items: [{ id: 'm1', label: 'Portfolio', url: '/hello-world', children: [] }] },
        ],
      },
    })) as { redirectsCreated: number; menusCreated: number }

    expect(extrasRes).toEqual({ redirectsCreated: 2, menusCreated: 1 })

    clearRedirectCache(SITE)
    const dateHit = await findRedirect(db, SITE, '/2024/05/12/hello-world/')
    expect(dateHit?.to).toBe('/hello-world')
    const queryHit = await findRedirect(db, SITE, '/', '?p=42&utm_source=google')
    expect(queryHit?.to).toBe('/hello-world')
    expect(queryHit?.matchedQuery).toBe(true)

    const [menuRow] = await db.select().from(menus).where(and(eq(menus.siteId, SITE), eq(menus.name, 'Main Menu')))
    expect(menuRow?.items).toHaveLength(1)
  })
})
