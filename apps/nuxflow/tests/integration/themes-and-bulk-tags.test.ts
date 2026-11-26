/**
 * Integration tests for Bundle 4:
 *  - Themes: PATCH metadata/thumbnail, POST duplicate, GET export (.zip)
 *  - Taxonomies: POST merge terms, POST bulk-delete terms, POST /api/v1/content/bulk-terms
 *  - MCP: create_term tool
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { unzipSync, strFromU8 } from 'fflate'
import { contentItems, contentTaxonomyTerms, contentTypes, taxonomies, taxonomyTerms, themes } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const kvStore = new Map<string, string>()
vi.mock('../../server/utils/cf-env', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getCfBindings: () => ({
    kv: {
      get: async (k: string) => kvStore.get(k) ?? null,
      put: async (k: string, v: string) => { kvStore.set(k, v) },
      delete: async (k: string) => { kvStore.delete(k) },
      list: async ({ prefix }: { prefix?: string }) => ({
        keys: [...kvStore.keys()].filter(k => !prefix || k.startsWith(prefix)).map(name => ({ name })),
        list_complete: true,
      }),
    },
  }),
  waitUntil: (_e: unknown, p: Promise<unknown>) => { void p },
}))

const { default: patchTheme } = await import('../../server/api/v1/themes/[id]/index.patch')
const { default: duplicateTheme } = await import('../../server/api/v1/themes/[id]/duplicate.post')
const { default: exportTheme } = await import('../../server/api/v1/themes/[id]/export.get')
const { default: mergeTerms } = await import('../../server/api/v1/taxonomies/[id]/terms/merge.post')
const { default: bulkDeleteTerms } = await import('../../server/api/v1/taxonomies/[id]/terms/bulk-delete.post')
const { default: bulkContentTerms } = await import('../../server/api/v1/content/bulk-terms.post')
const { callTool } = await import('../../server/utils/mcp-tools')

type Handler = (e: H3Event) => Promise<unknown>

const SITE = 'site-bundle4'
let adminId: string
let editorId: string
let taxId: string
let postTypeId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'bundle4.test' })
  adminId = await seedUser(db, { email: 'admin@bundle4.test' })
  editorId = await seedUser(db, { email: 'editor@bundle4.test' })
  await seedRole(db, adminId, SITE, 'admin')
  await seedRole(db, editorId, SITE, 'editor')

  postTypeId = ulid()
  await db.insert(contentTypes).values({ id: postTypeId, siteId: SITE, slug: 'post', name: 'Posts', singularName: 'Post' })

  taxId = ulid()
  await db.insert(taxonomies).values({ id: taxId, siteId: SITE, slug: 'tag', name: 'Tags', singularName: 'Tag', isHierarchical: false })
})

afterAll(teardownTestDb)

function ev(userId: string, opts: { params?: Record<string, string>; body?: unknown } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: userId, name: 'U', email: 'u@bundle4.test' } },
    params: opts.params,
    body: opts.body,
  }) as unknown as H3Event
}

describe('Themes — thumbnail, duplicate, and export', () => {
  it('updates thumbnail, duplicates with CSS, and exports a valid .zip', async () => {
    const db = getCurrentTestDb()
    const themeId = ulid()
    await db.insert(themes).values({
      id: themeId,
      siteId: SITE,
      packageName: `@dynamic/theme-${themeId}`,
      name: 'Ocean',
      version: '1.2.0',
      isActive: false,
      hasCss: true,
      cssVersion: 1,
    })
    kvStore.set(`theme:${SITE}:${themeId}:css:v1`, ':root { --nuxflow-primary: #0ea5e9; }')

    // Set thumbnail
    await (patchTheme as Handler)(ev(adminId, { params: { id: themeId }, body: { thumbnail: '/_nuxflow/media/ocean.jpg' } }))
    const updated = await db.query.themes.findFirst({ where: eq(themes.id, themeId) })
    expect((updated?.settings as { thumbnail?: string } | null)?.thumbnail).toBe('/_nuxflow/media/ocean.jpg')

    // Duplicate
    const dup = await (duplicateTheme as Handler)(ev(adminId, { params: { id: themeId } })) as { id: string; name: string }
    expect(dup.name).toBe('Ocean (Copy)')
    const dupRow = await db.query.themes.findFirst({ where: eq(themes.id, dup.id) })
    expect(dupRow?.isActive).toBe(false)
    expect((dupRow?.settings as { thumbnail?: string } | null)?.thumbnail).toBe('/_nuxflow/media/ocean.jpg')

    // Export zip
    const zipBytes = await (exportTheme as Handler)(ev(adminId, { params: { id: themeId } })) as Uint8Array
    const unzipped = unzipSync(zipBytes)
    expect(strFromU8(unzipped['theme.css']!)).toContain('--nuxflow-primary: #0ea5e9')
    expect(JSON.parse(strFromU8(unzipped['theme.json']!))).toMatchObject({
      name: 'Ocean',
      version: '1.2.0',
      thumbnail: '/_nuxflow/media/ocean.jpg',
    })
  })
})

describe('Bulk tag tools — merge, bulk delete, bulk tag posts, and MCP create_term', () => {
  it('merges two terms without duplicating assignments and deletes the source term', async () => {
    const db = getCurrentTestDb()
    const srcId = ulid()
    const dstId = ulid()
    const itemA = ulid()
    const itemB = ulid()
    await db.insert(taxonomyTerms).values([
      { id: srcId, taxonomyId: taxId, name: 'JS', slug: 'js' },
      { id: dstId, taxonomyId: taxId, name: 'JavaScript', slug: 'javascript' },
    ])
    await db.insert(contentItems).values([
      { id: itemA, siteId: SITE, typeId: postTypeId, title: 'A', slug: 'merge-a', status: 'published', visibility: 'public', locale: 'en' },
      { id: itemB, siteId: SITE, typeId: postTypeId, title: 'B', slug: 'merge-b', status: 'published', visibility: 'public', locale: 'en' },
    ])
    await db.insert(contentTaxonomyTerms).values([
      { contentItemId: itemA, termId: srcId },
      { contentItemId: itemB, termId: srcId },
      { contentItemId: itemB, termId: dstId }, // already has both
    ])

    const res = await (mergeTerms as Handler)(ev(editorId, { params: { id: taxId }, body: { sourceTermId: srcId, targetTermId: dstId } })) as { ok: boolean; movedItems: number }
    expect(res.ok).toBe(true)
    expect(res.movedItems).toBe(2)

    expect(await db.query.taxonomyTerms.findFirst({ where: eq(taxonomyTerms.id, srcId) })).toBeUndefined()
    const rows = await db.select().from(contentTaxonomyTerms).where(eq(contentTaxonomyTerms.termId, dstId))
    expect(rows.map(r => r.contentItemId).sort()).toEqual([itemA, itemB].sort())
  })

  it('bulk-tags posts and bulk-deletes terms', async () => {
    const db = getCurrentTestDb()
    const t1 = ulid()
    const t2 = ulid()
    const p1 = ulid()
    const p2 = ulid()
    await db.insert(taxonomyTerms).values([
      { id: t1, taxonomyId: taxId, name: 'News', slug: 'news' },
      { id: t2, taxonomyId: taxId, name: 'Tips', slug: 'tips' },
    ])
    await db.insert(contentItems).values([
      { id: p1, siteId: SITE, typeId: postTypeId, title: 'P1', slug: 'bulk-p1', status: 'draft', visibility: 'public', locale: 'en' },
      { id: p2, siteId: SITE, typeId: postTypeId, title: 'P2', slug: 'bulk-p2', status: 'draft', visibility: 'public', locale: 'en' },
    ])

    const tagRes = await (bulkContentTerms as Handler)(ev(editorId, { body: { itemIds: [p1, p2], addTermIds: [t1, t2] } })) as { updated: number }
    expect(tagRes.updated).toBe(2)

    const assigned = await db.select().from(contentTaxonomyTerms).where(and(eq(contentTaxonomyTerms.contentItemId, p1)))
    expect(assigned).toHaveLength(2)

    const delRes = await (bulkDeleteTerms as Handler)(ev(editorId, { params: { id: taxId }, body: { termIds: [t1, t2] } })) as { deleted: number }
    expect(delRes.deleted).toBe(2)
    expect(await db.query.taxonomyTerms.findFirst({ where: eq(taxonomyTerms.id, t1) })).toBeUndefined()
  })

  it('creates a taxonomy term via MCP create_term', async () => {
    const db = getCurrentTestDb()
    const event = ev(editorId)
    ;(event.context as Record<string, unknown>).apiKeyScopes = ['write:content']
    const res = await callTool('create_term', { taxonomy: 'tag', name: 'Release Notes', description: 'Product updates' }, {
      db,
      event,
      siteId: SITE,
      apiKeyUserId: editorId,
      apiKeyRole: 'editor',
    })
    const parsed = JSON.parse(res.content[0]!.text) as { id: string; path: string; name: string; slug: string }
    expect(parsed).toMatchObject({ path: 'tag/release-notes', name: 'Release Notes', slug: 'release-notes' })

    const row = await db.query.taxonomyTerms.findFirst({ where: eq(taxonomyTerms.id, parsed.id) })
    expect(row?.description).toBe('Product updates')
  })
})
