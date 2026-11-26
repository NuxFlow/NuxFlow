/**
 * Integration tests for GET /api/v1/admin/search (admin command palette search).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { contentItems, contentTypes, forms, media, menus, taxonomies, taxonomyTerms } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'
import type { AdminSearchResponse } from '../../shared/lib/admin-search-types'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

vi.mock('../../server/utils/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(undefined),
}))

const { default: searchHandler } = await import('../../server/api/v1/admin/search.get')

type Handler = (e: H3Event) => Promise<AdminSearchResponse>

const SITE_A = 'site-admin-search-a'
const SITE_B = 'site-admin-search-b'

let viewerId: string
let editorId: string
let adminId: string
let superId: string
let memberId: string

function ev(userId: string | null, q: string, siteId = SITE_A) {
  return createMockEvent({
    siteId,
    session: userId ? { user: { id: userId, name: 'U', email: 'u@example.com' } } : null,
    query: { q },
  }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()

  await seedSite(db, { id: SITE_A, name: 'Orion Studio', domain: 'orion.search.test' })
  await seedSite(db, { id: SITE_B, name: 'Other Site', domain: 'other.search.test' })

  viewerId = await seedUser(db, { name: 'Orion Viewer', email: 'viewer@orion.test' })
  editorId = await seedUser(db, { name: 'Orion Editor', email: 'editor@orion.test' })
  adminId = await seedUser(db, { name: 'Orion Admin', email: 'admin@orion.test' })
  superId = await seedUser(db, { name: 'Orion Super', email: 'super@orion.test' })
  memberId = await seedUser(db, { name: 'Orion Member', email: 'member@orion.test' })

  await seedRole(db, viewerId, SITE_A, 'viewer')
  await seedRole(db, editorId, SITE_A, 'editor')
  await seedRole(db, adminId, SITE_A, 'admin')
  await seedRole(db, superId, SITE_A, 'super_admin')
  await seedRole(db, memberId, SITE_A, 'member')

  // Seed content types + items in both sites
  await db.insert(contentTypes).values([
    { id: 'ct-a-post', siteId: SITE_A, slug: 'post', name: 'Posts', singularName: 'Post' },
    { id: 'ct-b-post', siteId: SITE_B, slug: 'post', name: 'Posts', singularName: 'Post' },
  ])
  await db.insert(contentItems).values([
    { id: 'ci-a-1', siteId: SITE_A, typeId: 'ct-a-post', slug: 'orion-launch', title: 'Orion Launch Guide', status: 'published' },
    { id: 'ci-b-1', siteId: SITE_B, typeId: 'ct-b-post', slug: 'orion-secret', title: 'Orion Secret Tenant B', status: 'draft' },
  ])

  await db.insert(media).values([
    {
      id: 'med-a-1',
      siteId: SITE_A,
      filename: 'orion-banner.webp',
      originalName: 'orion-banner.webp',
      mimeType: 'image/webp',
      size: 1024,
      url: '/media/orion-banner.webp',
      storageProvider: 'r2',
      storageKey: `${SITE_A}/orion-banner.webp`,
    },
    {
      id: 'med-b-1',
      siteId: SITE_B,
      filename: 'orion-other.webp',
      originalName: 'orion-other.webp',
      mimeType: 'image/webp',
      size: 1024,
      url: '/media/orion-other.webp',
      storageProvider: 'r2',
      storageKey: `${SITE_B}/orion-other.webp`,
    },
  ])

  await db.insert(forms).values({
    id: 'form-a-1',
    siteId: SITE_A,
    name: 'Orion Contact Form',
    slug: 'orion-contact',
    status: 'active',
  })

  await db.insert(taxonomies).values({
    id: 'tax-a-1',
    siteId: SITE_A,
    slug: 'category',
    name: 'Categories',
  })
  await db.insert(taxonomyTerms).values({
    id: 'term-a-1',
    taxonomyId: 'tax-a-1',
    slug: 'orion-news',
    name: 'Orion News',
  })

  await db.insert(menus).values({
    id: 'menu-a-1',
    siteId: SITE_A,
    name: 'Orion Header Menu',
    location: 'header',
  })
})

afterAll(teardownTestDb)

describe('GET /api/v1/admin/search', () => {
  it('rejects unauthenticated callers and plain site members', async () => {
    await expect((searchHandler as Handler)(ev(null, 'orion'))).rejects.toMatchObject({ statusCode: 401 })
    await expect((searchHandler as Handler)(ev(memberId, 'orion'))).rejects.toMatchObject({ statusCode: 403 })
  })

  it('returns empty items when query is shorter than 2 characters', async () => {
    const res = await (searchHandler as Handler)(ev(viewerId, 'o'))
    expect(res).toEqual({ query: 'o', items: [] })
  })

  it('scopes results strictly to the current site and respects role gates', async () => {
    // Viewer sees content + media only
    const viewerRes = await (searchHandler as Handler)(ev(viewerId, 'orion'))
    expect(viewerRes.items.map(i => i.group).sort()).toEqual(['content', 'media'])
    expect(viewerRes.items.some(i => i.title.includes('Tenant B'))).toBe(false)
    expect(viewerRes.items.some(i => i.title.includes('orion-other'))).toBe(false)

    // Editor adds forms, taxonomies, menus (still no users or sites)
    const editorRes = await (searchHandler as Handler)(ev(editorId, 'orion'))
    expect(new Set(editorRes.items.map(i => i.group))).toEqual(new Set(['content', 'media', 'forms', 'taxonomies', 'menus']))

    // Admin adds users (still no sites)
    const adminRes = await (searchHandler as Handler)(ev(adminId, 'orion'))
    expect(new Set(adminRes.items.map(i => i.group))).toEqual(new Set(['content', 'media', 'forms', 'taxonomies', 'menus', 'users']))

    // Super admin sees sites too
    const superRes = await (searchHandler as Handler)(ev(superId, 'orion'))
    expect(new Set(superRes.items.map(i => i.group))).toEqual(new Set(['content', 'media', 'forms', 'taxonomies', 'menus', 'users', 'sites']))
  })

  it('escapes LIKE wildcard characters so % does not match everything', async () => {
    const res = await (searchHandler as Handler)(ev(superId, '%%'))
    expect(res.items).toEqual([])
  })
})
