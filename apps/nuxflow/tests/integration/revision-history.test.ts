import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { contentItems, contentRevisions, taxonomies, taxonomyTerms } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedContentItem, seedContentType, seedRole, seedSite, seedUser } from '../helpers/seed'
import patchContentHandler from '../../server/api/v1/content/[id].patch'
import listRevisionsHandler from '../../server/api/v1/content/[id]/revisions.get'
import createCheckpointHandler from '../../server/api/v1/content/[id]/revisions.post'
import getRevisionDetailHandler from '../../server/api/v1/content/[id]/revisions/[revisionId]/index.get'
import restoreRevisionHandler from '../../server/api/v1/content/[id]/revisions/[revisionId]/restore.post'
import { getContentTermIds } from '../../server/utils/taxonomy'
import type { RevisionDetail, RevisionSummary } from '../../shared/lib/editor-types'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const SITE = 'site-revisions-01'
let editorId: string
let pageTypeId: string
let termA: string
let termB: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'revisions.localhost' })
  editorId = await seedUser(db, { name: 'Grace Hopper', email: 'grace@revisions.test' })
  await seedRole(db, editorId, SITE, 'editor')
  pageTypeId = await seedContentType(db, SITE, { slug: 'post', name: 'Post' })
  await db.insert(taxonomies).values({ id: 'tax-rev-tags', siteId: SITE, slug: 'tags', name: 'Tags' })
  termA = 'term-rev-release'
  termB = 'term-rev-guide'
  await db.insert(taxonomyTerms).values([
    { id: termA, taxonomyId: 'tax-rev-tags', slug: 'release', name: 'Release' },
    { id: termB, taxonomyId: 'tax-rev-tags', slug: 'guide', name: 'Guide' },
  ])
})

afterAll(async () => {
  await teardownTestDb()
})

function editorEvent(opts: Parameters<typeof createMockEvent>[0] = {}): H3Event {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: editorId, email: 'grace@revisions.test', name: 'Grace Hopper' } },
    ...opts,
  })
}

describe('better revision history (integration)', () => {
  it('coalesces rapid autosaves within 10 minutes while recording manual saves, publish transitions, and named checkpoints', async () => {
    const db = getCurrentTestDb()
    const itemId = await seedContentItem(db, SITE, pageTypeId, {
      slug: 'coalesce-post',
      title: 'Draft v1',
      status: 'draft',
      seoTitle: 'SEO v1',
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'First draft' }] }] },
    })

    // 3 rapid autosaves within seconds -> should coalesce into 1 autosave row
    for (const n of [2, 3, 4]) {
      await patchContentHandler(editorEvent({
        method: 'PATCH',
        params: { id: itemId },
        body: {
          title: `Draft v${n}`,
          saveMode: 'autosave',
        },
      }))
    }

    const afterAutosaves = await listRevisionsHandler(editorEvent({ method: 'GET', params: { id: itemId } })) as { revisions: RevisionSummary[] }
    expect(afterAutosaves.revisions).toHaveLength(1)
    expect(afterAutosaves.revisions[0]?.kind).toBe('autosave')
    expect(afterAutosaves.revisions[0]?.authorName).toBe('Grace Hopper')

    // Manual save creates a distinct milestone with full snapshot
    await patchContentHandler(editorEvent({
      method: 'PATCH',
      params: { id: itemId },
      body: {
        seoTitle: 'SEO v2',
        termIds: [termA],
        saveMode: 'manual',
      },
    }))

    // Publishing creates a 'publish' milestone
    await patchContentHandler(editorEvent({
      method: 'PATCH',
      params: { id: itemId },
      body: { status: 'published', saveMode: 'manual' },
    }))

    // Explicit named checkpoint
    const checkpoint = await createCheckpointHandler(editorEvent({
      method: 'POST',
      params: { id: itemId },
      body: { summary: 'Before Black Friday edits' },
    })) as { id: string; summary: string; kind: string }
    expect(checkpoint.kind).toBe('milestone')

    const listed = await listRevisionsHandler(editorEvent({ method: 'GET', params: { id: itemId } })) as { revisions: RevisionSummary[] }
    expect(listed.revisions.map(r => r.kind)).toEqual(['milestone', 'publish', 'milestone', 'autosave'])
    expect(listed.revisions[0]?.summary).toBe('Before Black Friday edits')
    expect(listed.revisions[0]?.hasSnapshot).toBe(true)
  })

  it('previews a revision with diff data and supports selective vs full restore', async () => {
    const db = getCurrentTestDb()
    const itemId = await seedContentItem(db, SITE, pageTypeId, {
      slug: 'restore-post',
      title: 'Original Title',
      status: 'draft',
      seoTitle: 'Original SEO',
      excerpt: 'Original excerpt',
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Original body' }] }] },
    })

    // Attach termA then save a manual edit changing title, body, SEO, excerpt, and terms
    await patchContentHandler(editorEvent({
      method: 'PATCH',
      params: { id: itemId },
      body: { termIds: [termA], saveMode: 'manual' },
    }))
    await patchContentHandler(editorEvent({
      method: 'PATCH',
      params: { id: itemId },
      body: {
        title: 'Updated Title',
        seoTitle: 'Updated SEO',
        excerpt: 'Updated excerpt',
        termIds: [termB],
        content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Updated body' }] }] },
        saveMode: 'manual',
      },
    }))

    const listed = await listRevisionsHandler(editorEvent({ method: 'GET', params: { id: itemId } })) as { revisions: RevisionSummary[] }
    const targetRev = listed.revisions[0]! // state right before 'Updated Title' (had Original Title, Original SEO, termA)

    const detail = await getRevisionDetailHandler(editorEvent({
      method: 'GET',
      params: { id: itemId, revisionId: targetRev.id },
    })) as RevisionDetail
    expect(detail.title).toBe('Original Title')
    expect(detail.snapshot?.seoTitle).toBe('Original SEO')
    expect(detail.termNames).toEqual(['Release'])
    expect(detail.current.title).toBe('Updated Title')
    expect(detail.current.termNames).toEqual(['Guide'])

    // 0. An unknown scope is refused, not treated as 'full' (nothing changes)
    await expect(restoreRevisionHandler(editorEvent({
      method: 'POST',
      params: { id: itemId, revisionId: targetRev.id },
      body: { scope: 'everything' },
    }))).rejects.toMatchObject({ statusCode: 422 })
    const [unchanged] = await db.select().from(contentItems).where(eq(contentItems.id, itemId))
    expect(unchanged?.title).toBe('Updated Title')

    // 1. Restore title & body only -> SEO and tags stay Updated
    await restoreRevisionHandler(editorEvent({
      method: 'POST',
      params: { id: itemId, revisionId: targetRev.id },
      body: { scope: 'content' },
    }))
    const [afterContentRestore] = await db.select().from(contentItems).where(eq(contentItems.id, itemId))
    expect(afterContentRestore?.title).toBe('Original Title')
    expect(afterContentRestore?.seoTitle).toBe('Updated SEO')
    expect(await getContentTermIds(db, itemId)).toEqual([termB])

    // 2. Restore full version -> SEO, excerpt, and tags revert too, and a 'restore' snapshot was saved
    await restoreRevisionHandler(editorEvent({
      method: 'POST',
      params: { id: itemId, revisionId: targetRev.id },
      body: { scope: 'full' },
    }))
    const [afterFullRestore] = await db.select().from(contentItems).where(eq(contentItems.id, itemId))
    expect(afterFullRestore?.seoTitle).toBe('Original SEO')
    expect(afterFullRestore?.excerpt).toBe('Original excerpt')
    expect(await getContentTermIds(db, itemId)).toEqual([termA])

    const allRevs = await db.select().from(contentRevisions).where(eq(contentRevisions.itemId, itemId))
    expect(allRevs.some(r => r.kind === 'restore')).toBe(true)
  })
})
