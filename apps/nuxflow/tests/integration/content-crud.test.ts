/**
 * Integration tests for content CRUD operations:
 *   POST /api/v1/content            — create
 *   PATCH /api/v1/content/[id]      — update, including optimistic locking
 *   DELETE /api/v1/content/[id]     — delete
 *
 * The author role can create and update; editor is required to delete.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'
import { auditLogs, contentItems, contentRevisions, redirects } from '@nuxflow/db/schema'
import { desc, eq } from 'drizzle-orm'
import createHandler from '../../server/api/v1/content/index.post'
import patchHandler from '../../server/api/v1/content/[id].patch'
import deleteHandler from '../../server/api/v1/content/[id].delete'
import makeHomepageHandler from '../../server/api/v1/content/[id]/make-homepage.post'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

// broadcastPushToSite is fire-and-forget in the PATCH handler; silence it
vi.mock('../../server/utils/webpush', () => ({
  broadcastPushToSite: vi.fn().mockResolvedValue(undefined),
}))

// upsertContentEmbedding()/deleteContentEmbedding() are tested directly (and in more
// depth) in embeddings.test.ts — mocked here purely to verify the three content routes
// actually call them with the right arguments (the wiring, not the embedding logic itself).
const mockUpsertContentEmbedding = vi.fn().mockResolvedValue(undefined)
const mockDeleteContentEmbedding = vi.fn().mockResolvedValue(undefined)
vi.mock('../../server/utils/embeddings', () => ({
  upsertContentEmbedding: (...args: unknown[]) => mockUpsertContentEmbedding(...args),
  deleteContentEmbedding: (...args: unknown[]) => mockDeleteContentEmbedding(...args),
}))

const SITE = 'site-crud-01'
let authorId: string
let editorId: string
let typeId: string
let existingItemId: string

type HandlerFn = (e: H3Event) => Promise<unknown>

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()

  await seedSite(db, { id: SITE, domain: 'crud.localhost' })
  authorId = await seedUser(db, { email: 'author@crud.test' })
  editorId = await seedUser(db, { email: 'editor@crud.test' })
  await seedRole(db, authorId, SITE, 'author')
  await seedRole(db, editorId, SITE, 'editor')
  typeId = await seedContentType(db, SITE, { slug: 'post', name: 'Posts', singularName: 'Post' })
  // Owned by the author, and still a draft — the only state in which an author may edit
  // (see canEditContentItem); the ownership/status rules themselves are covered below.
  existingItemId = await seedContentItem(db, SITE, typeId, {
    authorId,
    slug: 'existing-post',
    title: 'Existing Post',
    status: 'draft',
    visibility: 'public',
    publishedAt: null,
  })
})

afterAll(teardownTestDb)

function asAuthor() {
  return { user: { id: authorId, name: 'Author', email: 'author@crud.test' } }
}
function asEditor() {
  return { user: { id: editorId, name: 'Editor', email: 'editor@crud.test' } }
}

function mkCreateEvent(body: unknown, role: 'author' | 'editor' = 'author') {
  return createMockEvent({
    siteId: SITE,
    session: role === 'editor' ? asEditor() : asAuthor(),
    body,
  }) as unknown as H3Event
}

function mkPatchEvent(body: unknown, id = existingItemId, role: 'author' | 'editor' = 'author') {
  return createMockEvent({
    siteId: SITE,
    session: role === 'editor' ? asEditor() : asAuthor(),
    body,
    params: { id },
  }) as unknown as H3Event
}

function mkDeleteEvent(id = existingItemId, role: 'author' | 'editor' = 'editor', permanent = false) {
  return createMockEvent({
    siteId: SITE,
    session: role === 'editor' ? asEditor() : asAuthor(),
    params: { id },
    ...(permanent ? { query: { permanent: '1' } } : {}),
  }) as unknown as H3Event
}

// ---------------------------------------------------------------------------
// POST /api/v1/content
// ---------------------------------------------------------------------------

describe('POST /api/v1/content', () => {
  it('creates an item and returns its id', async () => {
    const event = mkCreateEvent({ title: 'New Post', slug: 'new-post', typeSlug: 'post' })
    const result = await (createHandler as HandlerFn)(event) as { id: string }
    expect(typeof result.id).toBe('string')
    expect(result.id.length).toBeGreaterThan(0)
  })

  it('sets status 201 on the response', async () => {
    const event = mkCreateEvent({ title: 'Status Post', slug: 'status-post', typeSlug: 'post' })
    await (createHandler as HandlerFn)(event)
    expect((event as unknown as { _status: number })._status).toBe(201)
  })

  it('persists the item in the database', async () => {
    const event = mkCreateEvent({ title: 'Persisted Post', slug: 'persisted-post', typeSlug: 'post' })
    const { id } = await (createHandler as HandlerFn)(event) as { id: string }

    const item = await getCurrentTestDb().query.contentItems.findFirst({
      where: eq(contentItems.id, id),
    })
    expect(item!.title).toBe('Persisted Post')
    expect(item!.slug).toBe('persisted-post')
    expect(item!.status).toBe('draft')
    expect(item!.authorId).toBe(authorId)
    expect(item!.siteId).toBe(SITE)
  })

  it('keeps the SEO and page fields sent with the first save', async () => {
    const event = mkCreateEvent({
      title: 'Full Post', slug: 'full-post', typeSlug: 'post',
      excerpt: 'Short summary', ogImage: 'https://cdn.example.com/a.jpg', canonicalUrl: 'https://example.com/full-post',
      focusKeyword: 'summary', metaRobots: 'noindex,follow', allowComments: true,
    })
    const { id } = await (createHandler as HandlerFn)(event) as { id: string }
    const item = await getCurrentTestDb().query.contentItems.findFirst({ where: eq(contentItems.id, id) })
    expect(item).toMatchObject({
      excerpt: 'Short summary', ogImage: 'https://cdn.example.com/a.jpg', canonicalUrl: 'https://example.com/full-post',
      focusKeyword: 'summary', metaRobots: 'noindex,follow', allowComments: true,
    })
  })

  it('accepts an explicit status', async () => {
    // Publishing directly requires editor+ (author is limited to draft/review).
    const event = mkCreateEvent({ title: 'Published Post', slug: 'pub-post', typeSlug: 'post', status: 'published' }, 'editor')
    const { id } = await (createHandler as HandlerFn)(event) as { id: string }
    const item = await getCurrentTestDb().query.contentItems.findFirst({ where: eq(contentItems.id, id) })
    expect(item!.status).toBe('published')
    // Feeds, sitemaps, and JSON-LD datePublished all read this — it used to stay null
    // for items created already published.
    expect(item!.publishedAt).toBeTruthy()
  })

  it('leaves publishedAt null for drafts', async () => {
    const event = mkCreateEvent({ title: 'Draft Post', slug: 'draft-post-pa', typeSlug: 'post' }, 'editor')
    const { id } = await (createHandler as HandlerFn)(event) as { id: string }
    const item = await getCurrentTestDb().query.contentItems.findFirst({ where: eq(contentItems.id, id) })
    expect(item!.publishedAt).toBeNull()
  })

  it('returns 403 when an author tries to create content already published', async () => {
    const event = mkCreateEvent({ title: 'Sneaky Post', slug: 'sneaky-post', typeSlug: 'post', status: 'published' })
    await expect((createHandler as HandlerFn)(event)).rejects.toMatchObject({ statusCode: 403 })
  })

  it('returns 404 when the typeSlug does not exist', async () => {
    await expect(
      (createHandler as HandlerFn)(mkCreateEvent({ title: 'X', slug: 'x', typeSlug: 'nonexistent-type' })),
    ).rejects.toMatchObject({ statusCode: 404 })
  })

  it('returns a validation error when title is missing', async () => {
    await expect(
      (createHandler as HandlerFn)(mkCreateEvent({ slug: 'no-title', typeSlug: 'post' })),
    ).rejects.toThrow()
  })

  it('returns 403 when the user has no role on this site', async () => {
    const guestId = await seedUser(getCurrentTestDb(), { email: 'guest@crud.test' })
    const event = createMockEvent({
      siteId: SITE,
      session: { user: { id: guestId, name: 'Guest', email: 'guest@crud.test' } },
      body: { title: 'Guest Post', slug: 'guest-post', typeSlug: 'post' },
    }) as unknown as H3Event
    await expect((createHandler as HandlerFn)(event)).rejects.toMatchObject({ statusCode: 403 })
  })
})

// ---------------------------------------------------------------------------
// PATCH /api/v1/content/[id]
// ---------------------------------------------------------------------------

describe('PATCH /api/v1/content/[id] — a save that changes nothing', () => {
  it('writes nothing: no version bump, no revision, no re-embedding', async () => {
    const db = getCurrentTestDb()
    const content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Same' }] }] }
    const id = await seedContentItem(db, SITE, typeId, {
      slug: 'no-op-save',
      title: 'Unchanged',
      status: 'published',
      visibility: 'public',
      content,
      excerpt: null,
    })
    const before = await db.query.contentItems.findFirst({ where: eq(contentItems.id, id) })
    mockUpsertContentEmbedding.mockClear()

    // The editor sends the whole form on every autosave — same values, nulls for blanks.
    const result = await (patchHandler as HandlerFn)(mkPatchEvent({
      title: 'Unchanged',
      slug: 'no-op-save',
      status: 'published',
      content: JSON.parse(JSON.stringify(content)),
      excerpt: null,
      ogImage: null,
    }, id, 'editor')) as { version: number }

    expect(result.version).toBe(before!.version)
    const after = await db.query.contentItems.findFirst({ where: eq(contentItems.id, id) })
    expect(after!.version).toBe(before!.version)
    expect(after!.updatedAt).toBe(before!.updatedAt)
    const revisions = await db.query.contentRevisions.findMany({ where: eq(contentRevisions.itemId, id) })
    expect(revisions).toHaveLength(0)
    expect(mockUpsertContentEmbedding).not.toHaveBeenCalled()
  })

  it('still saves when one field differs', async () => {
    const db = getCurrentTestDb()
    const id = await seedContentItem(db, SITE, typeId, { slug: 'one-field-differs', title: 'Same title', status: 'draft' })
    const result = await (patchHandler as HandlerFn)(mkPatchEvent({ title: 'Same title', seoTitle: 'New SEO title' }, id, 'editor')) as { version: number }
    expect(result.version).toBe(2)
  })
})

describe('PATCH /api/v1/content/[id] — basic updates', () => {
  it('updates the title and bumps the version number', async () => {
    const result = await (patchHandler as HandlerFn)(
      mkPatchEvent({ title: 'Updated Title' }),
    ) as { id: string; version: number }

    expect(result.version).toBe(2)
    const item = await getCurrentTestDb().query.contentItems.findFirst({
      where: eq(contentItems.id, existingItemId),
    })
    expect(item!.title).toBe('Updated Title')
    expect(item!.version).toBe(2)
  })

  it('returns 404 for an unknown id', async () => {
    await expect(
      (patchHandler as HandlerFn)(mkPatchEvent({ title: 'x' }, 'nonexistent-000000')),
    ).rejects.toMatchObject({ statusCode: 404 })
  })

  it('sets publishedAt when status transitions to published for the first time', async () => {
    const freshId = await seedContentItem(getCurrentTestDb(), SITE, typeId, {
      slug: 'first-publish-test',
      title: 'First Publish',
      status: 'draft',
      publishedAt: null,
    })

    // Publishing directly requires editor+ (author is limited to draft/review).
    await (patchHandler as HandlerFn)(mkPatchEvent({ status: 'published' }, freshId, 'editor'))

    const item = await getCurrentTestDb().query.contentItems.findFirst({
      where: eq(contentItems.id, freshId),
    })
    expect(item!.status).toBe('published')
    expect(item!.publishedAt).toBeTruthy()
  })

  it('returns 403 when an author tries to publish directly via PATCH', async () => {
    const freshId = await seedContentItem(getCurrentTestDb(), SITE, typeId, {
      slug: 'author-publish-blocked',
      title: 'Author Publish Blocked',
      status: 'draft',
      publishedAt: null,
    })
    await expect(
      (patchHandler as HandlerFn)(mkPatchEvent({ status: 'published' }, freshId)),
    ).rejects.toMatchObject({ statusCode: 403 })
  })

  it('snapshots a revision record before each update', async () => {
    const snapshotId = await seedContentItem(getCurrentTestDb(), SITE, typeId, {
      authorId,
      status: 'draft',
      slug: 'revision-target',
      title: 'Before Revision',
    })

    const countBefore = (
      await getCurrentTestDb().query.contentRevisions.findMany({
        where: eq(contentRevisions.itemId, snapshotId),
      })
    ).length

    await (patchHandler as HandlerFn)(mkPatchEvent({ title: 'After Revision' }, snapshotId))

    const countAfter = (
      await getCurrentTestDb().query.contentRevisions.findMany({
        where: eq(contentRevisions.itemId, snapshotId),
      })
    ).length

    expect(countAfter).toBe(countBefore + 1)
  })
})

// Standard CMS author model (canEditContentItem): editors edit anything; an author edits
// only their own items, and only while those are unpublished (draft/review). Without this,
// an author could rewrite an already-live page — or flip its members-only gate — without
// the editor role that publishing requires.
describe('PATCH /api/v1/content/[id] — author ownership and status rules', () => {
  it('forbids an author from editing a draft written by someone else', async () => {
    const othersDraft = await seedContentItem(getCurrentTestDb(), SITE, typeId, {
      authorId: editorId, status: 'draft', publishedAt: null, slug: 'others-draft',
    })
    await expect(
      (patchHandler as HandlerFn)(mkPatchEvent({ title: 'Hijacked' }, othersDraft)),
    ).rejects.toMatchObject({ statusCode: 403 })
  })

  it('forbids an author from editing their own item once it is published', async () => {
    const ownPublished = await seedContentItem(getCurrentTestDb(), SITE, typeId, {
      authorId, status: 'published', slug: 'own-published',
    })
    await expect(
      (patchHandler as HandlerFn)(mkPatchEvent({ title: 'Live edit', settings: { access: 'public' } }, ownPublished)),
    ).rejects.toMatchObject({ statusCode: 403 })
    const item = await getCurrentTestDb().query.contentItems.findFirst({ where: eq(contentItems.id, ownPublished) })
    expect(item!.title).not.toBe('Live edit')
  })

  it('lets an author edit their own item while it is in review', async () => {
    const ownReview = await seedContentItem(getCurrentTestDb(), SITE, typeId, {
      authorId, status: 'review', publishedAt: null, slug: 'own-review',
    })
    await expect(
      (patchHandler as HandlerFn)(mkPatchEvent({ title: 'Revised' }, ownReview)),
    ).resolves.toMatchObject({ id: ownReview })
  })

  it('forbids an author from archiving their own draft', async () => {
    const ownDraft = await seedContentItem(getCurrentTestDb(), SITE, typeId, {
      authorId, status: 'draft', publishedAt: null, slug: 'own-draft-archive',
    })
    await expect(
      (patchHandler as HandlerFn)(mkPatchEvent({ status: 'archived' }, ownDraft)),
    ).rejects.toMatchObject({ statusCode: 403 })
  })

  it('lets an editor edit any item, including a published page by an author', async () => {
    const authorsPublished = await seedContentItem(getCurrentTestDb(), SITE, typeId, {
      authorId, status: 'published', slug: 'authors-published',
    })
    await expect(
      (patchHandler as HandlerFn)(mkPatchEvent({ title: 'Edited by editor' }, authorsPublished, 'editor')),
    ).resolves.toMatchObject({ id: authorsPublished })
  })

  it('rejects a sourceItemId that belongs to another site', async () => {
    const db = getCurrentTestDb()
    const foreignSite = 'site-crud-foreign-source'
    await seedSite(db, { id: foreignSite, domain: 'foreign-source.localhost' })
    const foreignType = await seedContentType(db, foreignSite)
    const foreignItem = await seedContentItem(db, foreignSite, foreignType)
    await expect(
      (patchHandler as HandlerFn)(mkPatchEvent({ sourceItemId: foreignItem }, existingItemId, 'editor')),
    ).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('PATCH /api/v1/content/[id] — optimistic locking', () => {
  let lockItemId: string

  beforeAll(async () => {
    lockItemId = await seedContentItem(getCurrentTestDb(), SITE, typeId, {
      authorId,
      slug: 'lock-test-item',
      title: 'Lock Test',
      status: 'draft',
      publishedAt: null,
    })
  })

  it('returns 409 when expectedVersion does not match the stored version', async () => {
    await expect(
      (patchHandler as HandlerFn)(mkPatchEvent({ title: 'Conflict', expectedVersion: 999 }, lockItemId)),
    ).rejects.toMatchObject({ statusCode: 409 })
  })

  it('includes the real currentVersion in the 409 error data', async () => {
    await expect(
      (patchHandler as HandlerFn)(mkPatchEvent({ title: 'Conflict', expectedVersion: 999 }, lockItemId)),
    ).rejects.toMatchObject({ statusCode: 409, data: { currentVersion: 1 } })
  })

  it('succeeds and increments version when expectedVersion is correct', async () => {
    const result = await (patchHandler as HandlerFn)(
      mkPatchEvent({ title: 'No Conflict', expectedVersion: 1 }, lockItemId),
    ) as { version: number }
    expect(result.version).toBe(2)
  })

  it('subsequent update with stale expectedVersion returns 409 (version is now 2)', async () => {
    await expect(
      (patchHandler as HandlerFn)(mkPatchEvent({ title: 'Stale Again', expectedVersion: 1 }, lockItemId)),
    ).rejects.toMatchObject({ statusCode: 409, data: { currentVersion: 2 } })
  })
})

// ---------------------------------------------------------------------------
// DELETE /api/v1/content/[id]
// ---------------------------------------------------------------------------

describe('DELETE /api/v1/content/[id]', () => {
  let deleteTargetId: string

  beforeAll(async () => {
    deleteTargetId = await seedContentItem(getCurrentTestDb(), SITE, typeId, {
      slug: 'to-delete-item',
      title: 'To Delete',
    })
  })

  it('moves the item to the Trash, and deleting it again deletes it for good', async () => {
    const result = await (deleteHandler as HandlerFn)(mkDeleteEvent(deleteTargetId))
    expect(result).toMatchObject({ trashed: true, ids: [deleteTargetId] })
    const trashed = await getCurrentTestDb().query.contentItems.findFirst({
      where: eq(contentItems.id, deleteTargetId),
    })
    expect(trashed?.status).toBe('trashed')

    expect(await (deleteHandler as HandlerFn)(mkDeleteEvent(deleteTargetId))).toMatchObject({ deleted: true })
    const item = await getCurrentTestDb().query.contentItems.findFirst({
      where: eq(contentItems.id, deleteTargetId),
    })
    expect(item).toBeUndefined()
  })

  it('refuses to delete the homepage', async () => {
    const home = await seedContentItem(getCurrentTestDb(), SITE, typeId, { slug: 'home', title: 'Home' })
    await expect((deleteHandler as HandlerFn)(mkDeleteEvent(home))).rejects.toMatchObject({ statusCode: 409 })
  })

  it('deletes an original with its translations', async () => {
    const db = getCurrentTestDb()
    const original = await seedContentItem(db, SITE, typeId, { slug: 'about-translated', title: 'About' })
    const es = await seedContentItem(db, SITE, typeId, { slug: 'about-translated-es', title: 'Acerca de', locale: 'es', sourceItemId: original })
    await (deleteHandler as HandlerFn)(mkDeleteEvent(original, 'editor', true))
    expect(await db.query.contentItems.findFirst({ where: eq(contentItems.id, es) })).toBeUndefined()
  })

  it('returns 404 when the item does not exist', async () => {
    await expect(
      (deleteHandler as HandlerFn)(mkDeleteEvent('nonexistent-delete-id')),
    ).rejects.toMatchObject({ statusCode: 404 })
  })

  it('returns 403 when the user only has author role (editor required)', async () => {
    const authorOnlyId = await seedContentItem(getCurrentTestDb(), SITE, typeId, {
      slug: 'author-cannot-delete',
      title: 'Author Cannot Delete',
    })
    await expect(
      (deleteHandler as HandlerFn)(mkDeleteEvent(authorOnlyId, 'author')),
    ).rejects.toMatchObject({ statusCode: 403 })
  })

  it('returns 404 when the item belongs to a different site (cross-site isolation)', async () => {
    const otherSite = 'site-crud-other-01'
    const db = getCurrentTestDb()
    await seedSite(db, { id: otherSite, domain: 'other-crud.localhost' })
    const otherTypeId = await seedContentType(db, otherSite, { slug: 'post', name: 'Posts', singularName: 'Post' })
    const otherId = await seedContentItem(db, otherSite, otherTypeId, {
      slug: 'cross-site-item',
      title: 'Cross Site Item',
    })

    // editorId has a role on SITE, not otherSite — the handler scopes the query
    // by event.context.siteId (which is SITE), so it won't find the item from otherSite
    const event = createMockEvent({
      siteId: SITE,
      session: asEditor(),
      params: { id: otherId },
    }) as unknown as H3Event

    await expect((deleteHandler as HandlerFn)(event)).rejects.toMatchObject({ statusCode: 404 })
  })
})

// ---------------------------------------------------------------------------
// Vectorize embedding sync wiring — see embeddings.test.ts for upsertContentEmbedding's
// own logic; these confirm the three content routes actually call it (and with what).
// ---------------------------------------------------------------------------

describe('content routes — embedding sync wiring', () => {
  it('POST calls upsertContentEmbedding with the new item\'s id, title, and status', async () => {
    mockUpsertContentEmbedding.mockClear()
    const event = mkCreateEvent(
      { title: 'Embedding Wiring Post', slug: 'embedding-wiring-post', typeSlug: 'post', status: 'published' },
      'editor',
    )
    const result = await (createHandler as HandlerFn)(event) as { id: string }

    expect(mockUpsertContentEmbedding).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ contentItemId: result.id, siteId: SITE, title: 'Embedding Wiring Post', status: 'published' }),
    )
  })

  it('PATCH calls upsertContentEmbedding with the fully-merged state, not just the changed fields', async () => {
    const db = getCurrentTestDb()
    const id = await seedContentItem(db, SITE, typeId, {
      slug: 'patch-embedding-target',
      title: 'Original Title',
      excerpt: 'Original excerpt',
      status: 'published',
      visibility: 'public',
    })
    mockUpsertContentEmbedding.mockClear()

    // Only status is changed in this PATCH — title/excerpt are untouched and must still
    // be passed through from the existing row, not treated as blank.
    await (patchHandler as HandlerFn)(mkPatchEvent({ status: 'draft' }, id, 'editor'))

    expect(mockUpsertContentEmbedding).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        contentItemId: id,
        title: 'Original Title',
        excerpt: 'Original excerpt',
        status: 'draft',
      }),
    )
  })

  it('PATCH does not re-embed when only the body changed', async () => {
    const db = getCurrentTestDb()
    const id = await seedContentItem(db, SITE, typeId, { slug: 'body-only-embedding', title: 'Body only', status: 'published', visibility: 'public' })
    mockUpsertContentEmbedding.mockClear()

    await (patchHandler as HandlerFn)(mkPatchEvent({ content: { type: 'doc', content: [{ type: 'paragraph' }] } }, id, 'editor'))

    expect(mockUpsertContentEmbedding).not.toHaveBeenCalled()
  })

  it('DELETE calls deleteContentEmbedding with the deleted item\'s id', async () => {
    const db = getCurrentTestDb()
    const id = await seedContentItem(db, SITE, typeId, { slug: 'delete-embedding-target', title: 'To Delete' })
    mockDeleteContentEmbedding.mockClear()

    await (deleteHandler as HandlerFn)(mkDeleteEvent(id, 'editor', true))

    expect(mockDeleteContentEmbedding).toHaveBeenCalledWith(expect.anything(), id)
  })
})

// ---------------------------------------------------------------------------
// One live translation per language
// ---------------------------------------------------------------------------

describe('PATCH /api/v1/content/[id] — publishing a translation', () => {
  it('archives the live translation in the same language it replaces, and nothing else', async () => {
    const db = getCurrentTestDb()
    const src = await seedContentItem(db, SITE, typeId, { slug: 'tr-src', status: 'published' })
    const liveEs = await seedContentItem(db, SITE, typeId, { slug: 'tr-src-es', status: 'published', locale: 'es', sourceItemId: src })
    const liveFr = await seedContentItem(db, SITE, typeId, { slug: 'tr-src-fr', status: 'published', locale: 'fr', sourceItemId: src })
    const draftEs = await seedContentItem(db, SITE, typeId, { slug: 'tr-src-es-2', status: 'draft', locale: 'es', sourceItemId: src })

    await (patchHandler as HandlerFn)(mkPatchEvent({ status: 'published' }, draftEs, 'editor'))

    const status = async (id: string) => (await db.query.contentItems.findFirst({ where: eq(contentItems.id, id) }))!.status
    expect(await status(draftEs)).toBe('published')
    expect(await status(liveEs)).toBe('archived')
    expect(await status(liveFr)).toBe('published')
    expect(await status(src)).toBe('published')
  })
})

// ---------------------------------------------------------------------------
// POST /api/v1/content/[id]/make-homepage
// ---------------------------------------------------------------------------

describe('POST /api/v1/content/[id]/make-homepage', () => {
  const HOME_SITE = 'site-home-01'
  let homeEditorId: string
  let homeTypeId: string

  beforeAll(async () => {
    const db = getCurrentTestDb()
    await seedSite(db, { id: HOME_SITE, domain: 'home.localhost' })
    homeEditorId = await seedUser(db, { email: 'editor@home.test' })
    await seedRole(db, homeEditorId, HOME_SITE, 'editor')
    homeTypeId = await seedContentType(db, HOME_SITE, { slug: 'page' })
  })

  const call = (id: string, userId = homeEditorId) => (makeHomepageHandler as HandlerFn)(createMockEvent({
    siteId: HOME_SITE,
    session: { user: { id: userId, name: 'Editor', email: 'editor@home.test' } },
    params: { id },
  }) as unknown as H3Event) as Promise<{ id: string; previousHome: { id: string; slug: string } | null }>

  const get = (id: string) => getCurrentTestDb().query.contentItems.findFirst({ where: eq(contentItems.id, id) })

  it('publishes a draft at "home" and keeps the old homepage as a draft at /previous-home', async () => {
    const db = getCurrentTestDb()
    const oldHome = await seedContentItem(db, HOME_SITE, homeTypeId, { slug: 'home', title: 'Old home', status: 'published' })
    const generated = await seedContentItem(db, HOME_SITE, homeTypeId, { slug: 'home-2', title: 'New home', status: 'draft', publishedAt: null })

    const res = await call(generated)
    expect(res.previousHome).toMatchObject({ id: oldHome, slug: 'previous-home' })
    expect(await get(generated)).toMatchObject({ slug: 'home', status: 'published' })
    expect((await get(generated))!.publishedAt).toBeTruthy()
    expect(await get(oldHome)).toMatchObject({ slug: 'previous-home', status: 'draft' })

    // Doing it again with another page picks a free name for the one it replaces.
    const third = await seedContentItem(db, HOME_SITE, homeTypeId, { slug: 'home-3', status: 'draft' })
    const again = await call(third)
    expect(again.previousHome).toMatchObject({ id: generated, slug: 'previous-home-2' })
  })

  it('redirects a published page’s old address to /', async () => {
    const db = getCurrentTestDb()
    const about = await seedContentItem(db, HOME_SITE, homeTypeId, { slug: 'welcome', status: 'published' })
    await call(about)
    const rules = await db.query.redirects.findMany({ where: eq(redirects.siteId, HOME_SITE) })
    expect(rules).toEqual(expect.arrayContaining([expect.objectContaining({ from: '/welcome', to: '/' })]))
  })

  it('refuses a translation, and a viewer', async () => {
    const db = getCurrentTestDb()
    const src = await seedContentItem(db, HOME_SITE, homeTypeId, { slug: 'src-page' })
    const tr = await seedContentItem(db, HOME_SITE, homeTypeId, { slug: 'src-page-es', locale: 'es', sourceItemId: src })
    await expect(call(tr)).rejects.toMatchObject({ statusCode: 422 })

    const viewerId = await seedUser(db, { email: 'viewer@home.test' })
    await seedRole(db, viewerId, HOME_SITE, 'viewer')
    await expect(call(src, viewerId)).rejects.toMatchObject({ statusCode: 403 })
  })
})

describe('AI-assisted saves', () => {
  async function latestAudit(resourceId: string) {
    return getCurrentTestDb().query.auditLogs.findFirst({
      where: eq(auditLogs.resourceId, resourceId),
      orderBy: [desc(auditLogs.createdAt), desc(auditLogs.id)],
    })
  }

  it('records a kept AI suggestion as an ai_assisted_update with what was asked', async () => {
    await (patchHandler as HandlerFn)(mkPatchEvent({
      title: 'AI-assisted title',
      aiAssist: { kind: 'edit', instruction: 'Make the title shorter', summary: 'Shortened the title.' },
    }))
    const row = await latestAudit(existingItemId)
    expect(row!.action).toBe('ai_assisted_update')
    expect(row!.userId).toBe(authorId)
    expect((row!.after as { aiAssist: Record<string, string> }).aiAssist).toMatchObject({
      kind: 'edit', instruction: 'Make the title shorter', summary: 'Shortened the title.',
    })
  })

  it('records an ordinary save as a plain update', async () => {
    await (patchHandler as HandlerFn)(mkPatchEvent({ title: 'Typed by hand' }))
    const row = await latestAudit(existingItemId)
    expect(row!.action).toBe('update')
    expect((row!.after as Record<string, unknown>).aiAssist).toBeUndefined()
  })

  it('records an AI-assisted first save as ai_assisted_create', async () => {
    const { id } = await (createHandler as HandlerFn)(mkCreateEvent({
      title: 'Generated page', slug: 'generated-page', typeSlug: 'post',
      aiAssist: { kind: 'generate', instruction: 'A page about our cafe' },
    })) as { id: string }
    expect((await latestAudit(id))!.action).toBe('ai_assisted_create')
  })
})
