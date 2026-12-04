import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'
import { taxonomies, taxonomyTerms, auditLogs, redirects } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { default: listHandler } = await import('../../server/api/v1/taxonomies/index.get')
const { default: createHandler } = await import('../../server/api/v1/taxonomies/index.post')
const { default: patchHandler } = await import('../../server/api/v1/taxonomies/[id].patch')
const { default: deleteHandler } = await import('../../server/api/v1/taxonomies/[id].delete')
const { default: termsListHandler } = await import('../../server/api/v1/taxonomies/[id]/terms.get')
const { default: termCreateHandler } = await import('../../server/api/v1/taxonomies/[id]/terms.post')
const { default: termPatchHandler } = await import('../../server/api/v1/taxonomies/[id]/terms/[termId].patch')
const { default: termDeleteHandler } = await import('../../server/api/v1/taxonomies/[id]/terms/[termId].delete')

const SITE = 'site-tax-01'
const OTHER_SITE = 'site-tax-02'

let editorId: string
let authorId: string
let adminId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()

  await seedSite(db, { id: SITE, domain: 'tax.localhost' })
  await seedSite(db, { id: OTHER_SITE, domain: 'tax2.localhost' })

  editorId = await seedUser(db, { email: 'editor@tax.test', name: 'Editor' })
  authorId = await seedUser(db, { email: 'author@tax.test', name: 'Author' })
  adminId = await seedUser(db, { email: 'admin@tax.test', name: 'Admin' })

  await seedRole(db, editorId, SITE, 'editor')
  await seedRole(db, authorId, SITE, 'author')
  await seedRole(db, adminId, SITE, 'admin')
})

afterAll(teardownTestDb)

type Handler = (e: H3Event) => Promise<unknown>

function editorEvent(opts: { body?: unknown; params?: Record<string, string>; siteId?: string } = {}) {
  return createMockEvent({
    siteId: opts.siteId ?? SITE,
    session: { user: { id: editorId, name: 'Editor', email: 'editor@tax.test' } },
    body: opts.body,
    params: opts.params,
  }) as unknown as H3Event
}

function authorEvent(opts: { body?: unknown; params?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: authorId, name: 'Author', email: 'author@tax.test' } },
    body: opts.body,
    params: opts.params,
  }) as unknown as H3Event
}

function adminEvent(opts: { body?: unknown; params?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: adminId, name: 'Admin', email: 'admin@tax.test' } },
    body: opts.body,
    params: opts.params,
  }) as unknown as H3Event
}

async function seedTaxonomy(overrides: Partial<typeof taxonomies.$inferInsert> = {}) {
  const db = getCurrentTestDb()
  const id = overrides.id ?? ulid()
  await db.insert(taxonomies).values({
    id, siteId: SITE, slug: `tax-${id.toLowerCase()}`, name: 'Category', isHierarchical: false,
    ...overrides,
  })
  return id
}

async function seedTerm(taxonomyId: string, overrides: Partial<typeof taxonomyTerms.$inferInsert> = {}) {
  const db = getCurrentTestDb()
  const id = overrides.id ?? ulid()
  await db.insert(taxonomyTerms).values({
    id, taxonomyId, slug: `term-${id.toLowerCase()}`, name: 'Term',
    ...overrides,
  })
  return id
}

describe('GET /api/v1/taxonomies', () => {
  it('throws 401 when unauthenticated', async () => {
    const event = createMockEvent({ siteId: SITE, session: null }) as unknown as H3Event
    await expect((listHandler as Handler)(event)).rejects.toMatchObject({ statusCode: 401 })
  })

  it('counts the terms in each taxonomy', async () => {
    const taxId = await seedTaxonomy()
    await seedTerm(taxId)
    await seedTerm(taxId)
    const res = await (listHandler as Handler)(authorEvent()) as { taxonomies: { id: string; termCount: number }[] }
    expect(res.taxonomies.find(t => t.id === taxId)?.termCount).toBe(2)
  })

  it('lists taxonomies scoped to the current site only', async () => {
    const id = await seedTaxonomy({ name: 'Visible Here' })
    await seedTaxonomy({ id: ulid(), siteId: OTHER_SITE, name: 'Other Site Taxonomy', slug: 'other' })

    const result = await (listHandler as Handler)(authorEvent()) as { taxonomies: { id: string; name: string }[] }
    expect(result.taxonomies.some(t => t.id === id)).toBe(true)
    expect(result.taxonomies.some(t => t.name === 'Other Site Taxonomy')).toBe(false)
  })
})

describe('POST /api/v1/taxonomies', () => {
  it('throws 403 for author (below editor)', async () => {
    await expect(
      (createHandler as Handler)(authorEvent({ body: { name: 'Genre', slug: 'genre' } })),
    ).rejects.toMatchObject({ statusCode: 403 })
  })

  it('creates a taxonomy as editor and writes an audit log', async () => {
    const event = editorEvent({ body: { name: 'Genre', slug: `genre-${ulid().toLowerCase()}`, isHierarchical: true } })
    const result = await (createHandler as Handler)(event) as { id: string }
    expect(typeof result.id).toBe('string')

    const db = getCurrentTestDb()
    const row = await db.query.taxonomies.findFirst({ where: eq(taxonomies.id, result.id) })
    expect(row?.name).toBe('Genre')
    expect(row?.isHierarchical).toBe(true)

    const log = await db.query.auditLogs.findFirst({
      where: and(eq(auditLogs.resource, 'taxonomy'), eq(auditLogs.resourceId, result.id)),
    })
    expect(log?.action).toBe('create')
  })

  it('throws 409 on duplicate slug within the same site', async () => {
    const slug = `dup-${ulid().toLowerCase()}`
    await (createHandler as Handler)(editorEvent({ body: { name: 'First', slug } }))
    await expect(
      (createHandler as Handler)(editorEvent({ body: { name: 'Second', slug } })),
    ).rejects.toMatchObject({ statusCode: 409 })
  })
})

describe('PATCH /api/v1/taxonomies/:id', () => {
  it('updates name and writes audit log', async () => {
    const id = await seedTaxonomy({ name: 'Old Name' })
    const result = await (patchHandler as Handler)(
      editorEvent({ params: { id }, body: { name: 'New Name' } }),
    ) as { id: string }
    expect(result.id).toBe(id)

    const db = getCurrentTestDb()
    const row = await db.query.taxonomies.findFirst({ where: eq(taxonomies.id, id) })
    expect(row?.name).toBe('New Name')
  })

  it('throws 404 when taxonomy belongs to a different site', async () => {
    const id = await seedTaxonomy({ id: ulid(), siteId: OTHER_SITE, name: 'Foreign', slug: 'foreign' })
    await expect(
      (patchHandler as Handler)(editorEvent({ params: { id }, body: { name: 'Hijacked' } })),
    ).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('DELETE /api/v1/taxonomies/:id', () => {
  it('throws 403 for editor (below admin)', async () => {
    const id = await seedTaxonomy()
    await expect(
      (deleteHandler as Handler)(editorEvent({ params: { id } })),
    ).rejects.toMatchObject({ statusCode: 403 })
  })

  it('deletes as admin', async () => {
    const id = await seedTaxonomy()
    await (deleteHandler as Handler)(adminEvent({ params: { id } }))

    const db = getCurrentTestDb()
    const row = await db.query.taxonomies.findFirst({ where: eq(taxonomies.id, id) })
    expect(row).toBeUndefined()
  })
})

describe('taxonomy terms', () => {
  it('lists terms for a taxonomy', async () => {
    const taxId = await seedTaxonomy()
    const termId = await seedTerm(taxId, { name: 'Term A' })

    const result = await (termsListHandler as Handler)(
      authorEvent({ params: { id: taxId } }),
    ) as { terms: { id: string }[] }
    expect(result.terms.some(t => t.id === termId)).toBe(true)
  })

  it('lean, ids and q options return only what the editor picker needs', async () => {
    const taxId = await seedTaxonomy()
    const rose = await seedTerm(taxId, { name: 'Rose garden', slug: 'rose-garden', seoTitle: 'SEO' })
    const fern = await seedTerm(taxId, { name: 'Fern', slug: 'fern' })
    await seedTerm(taxId, { name: '100%_off', slug: 'hundred-off' })
    const foreign = await seedTerm(await seedTaxonomy(), { name: 'Rose elsewhere' })
    const list = async (query: Record<string, string>) => ((await (termsListHandler as Handler)(
      createMockEvent({ siteId: SITE, session: { user: { id: authorId, name: 'Author', email: 'author@tax.test' } }, params: { id: taxId }, query }) as unknown as H3Event,
    )) as { terms: Record<string, unknown>[] }).terms

    const lean = await list({ lean: '1' })
    expect(lean).toHaveLength(3)
    expect(Object.keys(lean[0]!).sort()).toEqual(['id', 'name', 'parentId', 'slug', 'sortOrder'])

    // ids from another taxonomy are ignored.
    expect((await list({ lean: '1', ids: `${fern},${foreign}` })).map(t => t.id)).toEqual([fern])
    expect((await list({ lean: '1', q: 'ROSE' })).map(t => t.id)).toEqual([rose])
    // % and _ are matched as characters, not wildcards.
    expect((await list({ lean: '1', q: '%_' })).map(t => t.name)).toEqual(['100%_off'])
    expect(await list({ lean: '1', limit: '1' })).toHaveLength(1)
    // No options: the full rows with counts, as the Categories & tags page uses.
    expect((await list({})).find(t => t.id === rose)).toMatchObject({ seoTitle: 'SEO', count: 0 })
  })

  it('throws 404 listing terms for a taxonomy on another site', async () => {
    const taxId = await seedTaxonomy({ id: ulid(), siteId: OTHER_SITE, name: 'Foreign', slug: 'foreign2' })
    await expect(
      (termsListHandler as Handler)(authorEvent({ params: { id: taxId } })),
    ).rejects.toMatchObject({ statusCode: 404 })
  })

  it('creates a term as editor', async () => {
    const taxId = await seedTaxonomy()
    const event = editorEvent({ params: { id: taxId }, body: { name: 'New Term', slug: `new-term-${ulid().toLowerCase()}` } })
    const result = await (termCreateHandler as Handler)(event) as { id: string }

    const db = getCurrentTestDb()
    const row = await db.query.taxonomyTerms.findFirst({ where: eq(taxonomyTerms.id, result.id) })
    expect(row?.taxonomyId).toBe(taxId)
  })

  it('updates a term', async () => {
    const taxId = await seedTaxonomy()
    const termId = await seedTerm(taxId, { name: 'Before' })

    await (termPatchHandler as Handler)(
      editorEvent({ params: { id: taxId, termId }, body: { name: 'After' } }),
    )

    const db = getCurrentTestDb()
    const row = await db.query.taxonomyTerms.findFirst({ where: eq(taxonomyTerms.id, termId) })
    expect(row?.name).toBe('After')
  })

  it('reparents children to null when a parent term is deleted and records a 410 redirect', async () => {
    const taxId = await seedTaxonomy({ slug: `cat-${ulid().toLowerCase()}` })
    const parentSlug = `parent-${ulid().toLowerCase()}`
    const parentId = await seedTerm(taxId, { name: 'Parent', slug: parentSlug })
    const childId = await seedTerm(taxId, { name: 'Child', parentId })

    const db = getCurrentTestDb()
    const tax = await db.query.taxonomies.findFirst({ where: eq(taxonomies.id, taxId) })

    await (termDeleteHandler as Handler)(editorEvent({ params: { id: taxId, termId: parentId } }))

    const parentRow = await db.query.taxonomyTerms.findFirst({ where: eq(taxonomyTerms.id, parentId) })
    const childRow = await db.query.taxonomyTerms.findFirst({ where: eq(taxonomyTerms.id, childId) })
    expect(parentRow).toBeUndefined()
    expect(childRow?.parentId).toBeNull()

    const gone = await db.query.redirects.findFirst({
      where: and(eq(redirects.siteId, SITE), eq(redirects.from, `/${tax!.slug}/${parentSlug}`)),
    })
    expect(gone?.statusCode).toBe(410)
    expect(gone?.to).toBe('')

    // Recreating a term with the same slug drops the stale 410 redirect.
    await (termCreateHandler as Handler)(editorEvent({ params: { id: taxId }, body: { name: 'Parent Again', slug: parentSlug } }))
    const cleared = await db.query.redirects.findFirst({
      where: and(eq(redirects.siteId, SITE), eq(redirects.from, `/${tax!.slug}/${parentSlug}`)),
    })
    expect(cleared).toBeUndefined()
  })

  it('creates a 301 redirect to the parent term when a nested term is deleted', async () => {
    const taxSlug = `hier-${ulid().toLowerCase()}`
    const taxId = await seedTaxonomy({ slug: taxSlug, isHierarchical: true })
    const parentId = await seedTerm(taxId, { name: 'Guides', slug: 'guides' })
    const childId = await seedTerm(taxId, { name: 'Beginner', slug: 'beginner', parentId })

    await (termDeleteHandler as Handler)(editorEvent({ params: { id: taxId, termId: childId } }))

    const db = getCurrentTestDb()
    const rule = await db.query.redirects.findFirst({
      where: and(eq(redirects.siteId, SITE), eq(redirects.from, `/${taxSlug}/beginner`)),
    })
    expect(rule?.statusCode).toBe(301)
    expect(rule?.to).toBe(`/${taxSlug}/guides`)
  })

  it('saves a sibling group order in one request, touching only rows that moved', async () => {
    const taxId = await seedTaxonomy({ isHierarchical: true })
    const parent = await seedTerm(taxId, { name: 'Parent', sortOrder: 0 })
    // 70 top-level terms all on 0 (as an import leaves them) — more than one statement's worth.
    const ids = [parent]
    for (let i = 0; i < 70; i++) ids.push(await seedTerm(taxId, { name: `T${i}`, sortOrder: 0 }))
    const child = await seedTerm(taxId, { name: 'Child', parentId: parent, sortOrder: 5 })

    const order = [...ids].reverse()
    const res = await (termCreateHandler as Handler)(
      editorEvent({ params: { id: taxId }, body: { action: 'reorder', parentId: null, termIds: order } }),
    ) as { updated: number }
    expect(res.updated).toBe(70) // the term that stayed on 0 isn't rewritten

    const db = getCurrentTestDb()
    const rows = await db.select().from(taxonomyTerms).where(eq(taxonomyTerms.taxonomyId, taxId))
    const byId = new Map(rows.map(r => [r.id, r.sortOrder]))
    order.forEach((id, i) => expect(byId.get(id)).toBe(i))
    expect(byId.get(child)).toBe(5)

    const audits = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, taxId), eq(auditLogs.action, 'reorder')))
    expect(audits).toHaveLength(1)
  })

  it('refuses a reorder whose list is not exactly the sibling group', async () => {
    const taxId = await seedTaxonomy()
    const a = await seedTerm(taxId, { name: 'A' })
    const b = await seedTerm(taxId, { name: 'B' })
    const foreign = await seedTerm(await seedTaxonomy(), { name: 'Elsewhere' })
    for (const termIds of [[a], [a, a, b], [a, b, foreign]]) {
      await expect((termCreateHandler as Handler)(
        editorEvent({ params: { id: taxId }, body: { action: 'reorder', parentId: null, termIds } }),
      )).rejects.toMatchObject({ statusCode: 409 })
    }
    await expect((termCreateHandler as Handler)(
      authorEvent({ params: { id: taxId }, body: { action: 'reorder', parentId: null, termIds: [b, a] } }),
    )).rejects.toMatchObject({ statusCode: 403 })
  })

  it('throws 404 when the term does not belong to the given taxonomy', async () => {
    const taxA = await seedTaxonomy()
    const taxB = await seedTaxonomy()
    const termInB = await seedTerm(taxB, { name: 'Belongs to B' })

    await expect(
      (termPatchHandler as Handler)(editorEvent({ params: { id: taxA, termId: termInB }, body: { name: 'Hijack' } })),
    ).rejects.toMatchObject({ statusCode: 404 })
  })
})
