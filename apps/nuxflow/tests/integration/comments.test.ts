import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'
import { comments, auditLogs, siteSettings } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

// rate-limit.ts relies on Nitro's auto-imported `useDb` global (not an explicit import),
// which isn't available in the Vitest environment — every other integration test whose
// route calls rateLimit() mocks it out the same way (see contact.test.ts). Only
// comments.post.ts (exercised below) actually calls it in this file.
const rateLimitMock = vi.fn().mockResolvedValue(undefined)
vi.mock('../../server/utils/rate-limit', () => ({
  rateLimit: (...args: unknown[]) => rateLimitMock(...args),
}))

// moderateText() itself is tested directly in moderation.test.ts — mocked here so these
// tests control its verdict without needing a real (or fully-mocked) AI provider chain.
const mockModerateText = vi.fn().mockResolvedValue(null)
vi.mock('../../server/utils/moderation', () => ({
  moderateText: (...args: unknown[]) => mockModerateText(...args),
}))

const { default: listHandler } = await import('../../server/api/v1/comments/index.get')
const { default: patchHandler } = await import('../../server/api/v1/comments/[id].patch')
const { default: replyHandler } = await import('../../server/api/v1/comments/[id]/reply.post')
const { default: deleteHandler } = await import('../../server/api/v1/comments/[id].delete')
const { default: publicListHandler } = await import('../../server/api/v1/content/[id]/comments.get')
const { default: postHandler } = await import('../../server/api/v1/content/[id]/comments.post')
const { clearCommentSettingsCache } = await import('../../server/utils/comment-settings')

const SITE = 'site-comments-01'
const OTHER_SITE = 'site-comments-02'

let editorId: string
let authorId: string
let itemId: string
let typeId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()

  await seedSite(db, { id: SITE, domain: 'comments.localhost' })
  await seedSite(db, { id: OTHER_SITE, domain: 'comments2.localhost' })

  editorId = await seedUser(db, { email: 'editor@comments.test', name: 'Editor' })
  authorId = await seedUser(db, { email: 'author@comments.test', name: 'Author' })

  await seedRole(db, editorId, SITE, 'editor')
  await seedRole(db, authorId, SITE, 'author')

  typeId = await seedContentType(db, SITE, { hasComments: true })
  itemId = await seedContentItem(db, SITE, typeId)
})

afterAll(teardownTestDb)

type Handler = (e: H3Event) => Promise<unknown>

function editorEvent(opts: { query?: Record<string, string>; body?: unknown; params?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: editorId, name: 'Editor', email: 'editor@comments.test' } },
    query: opts.query,
    body: opts.body,
    params: opts.params,
  }) as unknown as H3Event
}

function authorEvent(opts: { body?: unknown; params?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: authorId, name: 'Author', email: 'author@comments.test' } },
    body: opts.body,
    params: opts.params,
  }) as unknown as H3Event
}

async function seedComment(overrides: Partial<typeof comments.$inferInsert> = {}) {
  const db = getCurrentTestDb()
  const id = overrides.id ?? ulid()
  await db.insert(comments).values({
    id, siteId: SITE, itemId, body: 'Hello world', status: 'pending',
    guestName: 'Guest', guestEmail: 'guest@example.com',
    ...overrides,
  })
  return id
}

describe('GET /api/v1/comments', () => {
  it('throws 403 for author (below editor)', async () => {
    await expect((listHandler as Handler)(authorEvent())).rejects.toMatchObject({ statusCode: 403 })
  })

  it('defaults to pending status and is scoped to the current site', async () => {
    const pendingId = await seedComment({ status: 'pending' })
    const approvedId = await seedComment({ status: 'approved' })
    await seedComment({ id: ulid(), siteId: OTHER_SITE, itemId, status: 'pending' })

    const result = await (listHandler as Handler)(editorEvent()) as { comments: { id: string }[] }
    expect(result.comments.some(c => c.id === pendingId)).toBe(true)
    expect(result.comments.some(c => c.id === approvedId)).toBe(false)
  })

  it('returns all statuses when status=all', async () => {
    const approvedId = await seedComment({ status: 'approved' })
    const result = await (listHandler as Handler)(editorEvent({ query: { status: 'all' } })) as { comments: { id: string }[] }
    expect(result.comments.some(c => c.id === approvedId)).toBe(true)
  })
})

describe('PATCH /api/v1/comments/:id', () => {
  it('updates status and writes an audit log', async () => {
    const id = await seedComment({ status: 'pending' })
    const result = await (patchHandler as Handler)(
      editorEvent({ params: { id }, body: { status: 'approved' } }),
    ) as { id: string; status: string }
    expect(result.status).toBe('approved')

    const db = getCurrentTestDb()
    const row = await db.query.comments.findFirst({ where: eq(comments.id, id) })
    expect(row?.status).toBe('approved')

    const log = await db.query.auditLogs.findFirst({
      where: and(eq(auditLogs.resource, 'comment'), eq(auditLogs.resourceId, id)),
    })
    expect(log?.action).toBe('update')
  })

  it('throws 404 for a comment on another site', async () => {
    const id = await seedComment({ id: ulid(), siteId: OTHER_SITE })
    await expect(
      (patchHandler as Handler)(editorEvent({ params: { id }, body: { status: 'spam' } })),
    ).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('POST /api/v1/comments/:id/reply', () => {
  it('creates an approved reply, approves a pending parent, and writes an audit log', async () => {
    const parentId = await seedComment({ status: 'pending', body: 'Question?' })
    const result = await (replyHandler as Handler)(
      editorEvent({ params: { id: parentId }, body: { body: 'Here is the answer!' } }),
    ) as { id: string; parentId: string; itemId: string; status: string }

    expect(result.parentId).toBe(parentId)
    expect(result.itemId).toBe(itemId)
    expect(result.status).toBe('approved')

    const db = getCurrentTestDb()
    const replyRow = await db.query.comments.findFirst({ where: eq(comments.id, result.id) })
    const parentRow = await db.query.comments.findFirst({ where: eq(comments.id, parentId) })
    expect(replyRow?.body).toBe('Here is the answer!')
    expect(replyRow?.status).toBe('approved')
    expect(replyRow?.parentId).toBe(parentId)
    expect(parentRow?.status).toBe('approved')

    const log = await db.query.auditLogs.findFirst({
      where: and(eq(auditLogs.resource, 'comment'), eq(auditLogs.resourceId, result.id)),
    })
    expect(log?.action).toBe('create')
  })

  it('rejects empty reply body with 422 and scopes by site', async () => {
    const parentId = await seedComment({ status: 'approved' })
    await expect(
      (replyHandler as Handler)(editorEvent({ params: { id: parentId }, body: { body: '   ' } })),
    ).rejects.toMatchObject({ statusCode: 422 })

    const otherId = await seedComment({ id: ulid(), siteId: OTHER_SITE })
    await expect(
      (replyHandler as Handler)(editorEvent({ params: { id: otherId }, body: { body: 'Cross-site' } })),
    ).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('DELETE /api/v1/comments/:id', () => {
  it('reparents replies to null when a parent comment is deleted', async () => {
    const parentId = await seedComment({ body: 'Parent comment' })
    const childId = await seedComment({ body: 'Reply', parentId })

    await (deleteHandler as Handler)(editorEvent({ params: { id: parentId } }))

    const db = getCurrentTestDb()
    const parentRow = await db.query.comments.findFirst({ where: eq(comments.id, parentId) })
    const childRow = await db.query.comments.findFirst({ where: eq(comments.id, childId) })
    expect(parentRow).toBeUndefined()
    expect(childRow?.parentId).toBeNull()
  })
})

describe('GET /api/v1/content/:id/comments (public)', () => {
  it('only returns approved comments for an unauthenticated visitor', async () => {
    const approvedId = await seedComment({ status: 'approved', body: 'Public approved' })
    const pendingId = await seedComment({ status: 'pending', body: 'Hidden pending' })

    const event = createMockEvent({ siteId: SITE, session: null, params: { id: itemId } }) as unknown as H3Event
    const result = await (publicListHandler as Handler)(event) as { comments: { id: string }[] }

    expect(result.comments.some(c => c.id === approvedId)).toBe(true)
    expect(result.comments.some(c => c.id === pendingId)).toBe(false)
  })

  it('strips guestEmail from the public response', async () => {
    await seedComment({ status: 'approved', body: 'Has email', guestEmail: 'secret@example.com' })
    const event = createMockEvent({ siteId: SITE, session: null, params: { id: itemId } }) as unknown as H3Event
    const result = await (publicListHandler as Handler)(event) as { comments: Record<string, unknown>[] }

    for (const c of result.comments) {
      expect(c).not.toHaveProperty('guestEmail')
    }
  })

  // A signed-in commenter is stored with no guest name, only their account. The public list
  // used to send raw rows without the account's name, so they all showed as "Anonymous".
  it('names a signed-in commenter, without their email or account id', async () => {
    const id = await seedComment({ status: 'approved', body: 'From an account', guestName: null, guestEmail: null, authorId })
    const event = createMockEvent({ siteId: SITE, session: null, params: { id: itemId } }) as unknown as H3Event
    const result = await (publicListHandler as Handler)(event) as { comments: Record<string, unknown>[] }

    const comment = result.comments.find(c => c.id === id)
    expect(comment).toMatchObject({ authorName: 'Author', guestName: null })
    for (const c of result.comments) {
      expect(c).not.toHaveProperty('authorEmail')
      expect(c).not.toHaveProperty('authorId')
      expect(c).not.toHaveProperty('siteId')
    }
  })

  it('returns pending comments too when the caller is a real site member', async () => {
    const pendingId = await seedComment({ status: 'pending', body: 'Visible to editor' })
    const event = createMockEvent({
      siteId: SITE,
      session: { user: { id: editorId, name: 'Editor', email: 'editor@comments.test' } },
      params: { id: itemId },
    }) as unknown as H3Event

    const result = await (publicListHandler as Handler)(event) as { comments: { id: string }[] }
    expect(result.comments.some(c => c.id === pendingId)).toBe(true)
  })

  it('does not leak another site\'s pending comments to a session-holder with no role there', async () => {
    const otherTypeId = await seedContentType(getCurrentTestDb(), OTHER_SITE)
    const otherItemId = await seedContentItem(getCurrentTestDb(), OTHER_SITE, otherTypeId)
    const foreignPendingId = await seedComment({ id: ulid(), siteId: OTHER_SITE, itemId: otherItemId, status: 'pending' })

    // editorId has no role on OTHER_SITE
    const event = createMockEvent({
      siteId: OTHER_SITE,
      session: { user: { id: editorId, name: 'Editor', email: 'editor@comments.test' } },
      params: { id: otherItemId },
    }) as unknown as H3Event

    const result = await (publicListHandler as Handler)(event) as { comments: { id: string }[] }
    expect(result.comments.some(c => c.id === foreignPendingId)).toBe(false)
  })
})

describe('GET /api/v1/content/:id/comments (public) — who sees what', () => {
  function listAs(userId: string | null, id: string) {
    return (publicListHandler as Handler)(createMockEvent({
      siteId: SITE,
      session: userId ? { user: { id: userId, name: 'U', email: `${userId}@comments.test` } } : null,
      params: { id },
    }) as unknown as H3Event) as Promise<{ comments: { id: string }[] }>
  }

  it('does not show the moderation queue to a plain site member (below editor)', async () => {
    const memberId = await seedUser(getCurrentTestDb(), { email: 'member-list@comments.test' })
    await seedRole(getCurrentTestDb(), memberId, SITE, 'member')
    const pendingId = await seedComment({ status: 'pending', body: 'Queue only' })

    const result = await listAs(memberId, itemId)
    expect(result.comments.some(c => c.id === pendingId)).toBe(false)
  })

  it('404s for visitors on a draft, private, or members-only item — but not for moderators', async () => {
    const db = getCurrentTestDb()
    const draft = await seedContentItem(db, SITE, typeId, { status: 'draft', publishedAt: null })
    const priv = await seedContentItem(db, SITE, typeId, { visibility: 'private' })
    const members = await seedContentItem(db, SITE, typeId, { visibility: 'members' })
    for (const id of [draft, priv, members]) {
      await seedComment({ itemId: id, status: 'approved', body: 'Behind the gate' })
      await expect(listAs(null, id)).rejects.toMatchObject({ statusCode: 404 })
      // The site's team gets past a members gate (as for password pages), not a draft's.
      if (id === members) expect((await listAs(authorId, id)).comments).toHaveLength(1)
      else await expect(listAs(authorId, id)).rejects.toMatchObject({ statusCode: 404 })
      expect((await listAs(editorId, id)).comments).toHaveLength(1)
    }
  })

  it("shows a members-only item's comments when access is set to public", async () => {
    const open = await seedContentItem(getCurrentTestDb(), SITE, typeId, { visibility: 'members', settings: { access: 'public' } })
    await seedComment({ itemId: open, status: 'approved' })
    expect((await listAs(null, open)).comments).toHaveLength(1)
  })
})

describe('POST /api/v1/content/:id/comments', () => {
  it('auto-approves a comment from a real site member', async () => {
    const event = createMockEvent({
      siteId: SITE,
      session: { user: { id: editorId, name: 'Editor', email: 'editor@comments.test' } },
      params: { id: itemId },
      body: { body: 'Posted by a real member' },
    }) as unknown as H3Event

    const result = await (postHandler as Handler)(event) as { id: string; status: string }
    expect(result.status).toBe('approved')
  })

  // Regression test: this used to auto-approve any request carrying a valid session,
  // regardless of whether that session belonged to a member of THIS site — letting a
  // user with an account on some other site post live, unmoderated comments here.
  it('does NOT auto-approve a session-holder with no role on this site', async () => {
    const strangerId = await seedUser(getCurrentTestDb(), { email: 'stranger@comments.test', name: 'Stranger' })
    await seedRole(getCurrentTestDb(), strangerId, OTHER_SITE, 'admin')

    const event = createMockEvent({
      siteId: SITE,
      session: { user: { id: strangerId, name: 'Stranger', email: 'stranger@comments.test' } },
      params: { id: itemId },
      body: { body: 'Posted by a stranger with an account elsewhere' },
    }) as unknown as H3Event

    const result = await (postHandler as Handler)(event) as { id: string; status: string }
    expect(result.status).toBe('pending')

    const row = await getCurrentTestDb().query.comments.findFirst({ where: eq(comments.id, result.id) })
    expect(row?.status).toBe('pending')
  })

  // Regression test: any role used to auto-approve — including `member`, which anyone can
  // get by self-registering where public registration is open.
  it("holds a plain member's comment for moderation, but auto-approves an author", async () => {
    const memberId = await seedUser(getCurrentTestDb(), { email: 'member-post@comments.test' })
    await seedRole(getCurrentTestDb(), memberId, SITE, 'member')
    const post = (userId: string) => (postHandler as Handler)(createMockEvent({
      siteId: SITE,
      session: { user: { id: userId, name: 'U', email: 'u@comments.test' } },
      params: { id: itemId },
      body: { body: 'Hello' },
    }) as unknown as H3Event) as Promise<{ status: string }>

    expect((await post(memberId)).status).toBe('pending')
    expect((await post(authorId)).status).toBe('approved')
  })

  it("rejects a guest comment on a members-only item they can't read", async () => {
    const members = await seedContentItem(getCurrentTestDb(), SITE, typeId, { visibility: 'members' })
    await expect((postHandler as Handler)(createMockEvent({
      siteId: SITE,
      session: null,
      params: { id: members },
      body: { body: 'Hi', guestName: 'Guest', guestEmail: 'guest4@example.com' },
    }) as unknown as H3Event)).rejects.toMatchObject({ statusCode: 403 })
  })

  it('leaves an unauthenticated guest comment pending', async () => {
    const event = createMockEvent({
      siteId: SITE,
      session: null,
      params: { id: itemId },
      body: { body: 'Posted by a guest', guestName: 'Guest', guestEmail: 'guest2@example.com' },
    }) as unknown as H3Event

    const result = await (postHandler as Handler)(event) as { id: string; status: string }
    expect(result.status).toBe('pending')
  })

  // Comments are only open on published items with comments enabled — otherwise anyone
  // holding an item id could attach comments to drafts or to comment-disabled pages.
  function guestPost(id: string) {
    return createMockEvent({
      siteId: SITE,
      session: null,
      params: { id },
      body: { body: 'Hi', guestName: 'Guest', guestEmail: 'guest3@example.com' },
    }) as unknown as H3Event
  }

  it('rejects a comment on an unpublished (draft) item', async () => {
    const draftId = await seedContentItem(getCurrentTestDb(), SITE, typeId, { status: 'draft', publishedAt: null })
    await expect((postHandler as Handler)(guestPost(draftId))).rejects.toMatchObject({ statusCode: 403 })
  })

  it('rejects a comment when the item turns comments off, even if its type allows them', async () => {
    const closedId = await seedContentItem(getCurrentTestDb(), SITE, typeId, { allowComments: false })
    await expect((postHandler as Handler)(guestPost(closedId))).rejects.toMatchObject({ statusCode: 403 })
  })

  it('rejects a comment when the item inherits comments-off from its content type', async () => {
    const noCommentsType = await seedContentType(getCurrentTestDb(), SITE, { slug: 'no-comments', hasComments: false })
    const inheritedId = await seedContentItem(getCurrentTestDb(), SITE, noCommentsType)
    await expect((postHandler as Handler)(guestPost(inheritedId))).rejects.toMatchObject({ statusCode: 403 })
  })

  it('accepts a comment when the item turns comments on over a comments-off type', async () => {
    const noCommentsType = await seedContentType(getCurrentTestDb(), SITE, { slug: 'no-comments-2', hasComments: false })
    const openId = await seedContentItem(getCurrentTestDb(), SITE, noCommentsType, { allowComments: true })
    const result = await (postHandler as Handler)(guestPost(openId)) as { status: string }
    expect(result.status).toBe('pending')
  })

  it('rejects new comments site-wide when comments.enabled is false', async () => {
    const db = getCurrentTestDb()
    await db.insert(siteSettings).values({ id: ulid(), siteId: SITE, key: 'comments.enabled', value: false })
    clearCommentSettingsCache(SITE)
    try {
      await expect((postHandler as Handler)(guestPost(itemId))).rejects.toMatchObject({ statusCode: 403 })
    } finally {
      await db.delete(siteSettings).where(and(eq(siteSettings.siteId, SITE), eq(siteSettings.key, 'comments.enabled')))
      clearCommentSettingsCache(SITE)
    }
  })

  it('rejects new comments on old posts when comments.auto_close_days is set, while allowing recent ones', async () => {
    const db = getCurrentTestDb()
    const oldDate = new Date(Date.now() - 40 * 86_400_000).toISOString()
    const recentDate = new Date(Date.now() - 5 * 86_400_000).toISOString()
    const oldItemId = await seedContentItem(db, SITE, typeId, { publishedAt: oldDate })
    const recentItemId = await seedContentItem(db, SITE, typeId, { publishedAt: recentDate })

    await db.insert(siteSettings).values({ id: ulid(), siteId: SITE, key: 'comments.auto_close_days', value: 30 })
    clearCommentSettingsCache(SITE)
    try {
      await expect((postHandler as Handler)(guestPost(oldItemId))).rejects.toMatchObject({ statusCode: 403 })
      const ok = await (postHandler as Handler)(guestPost(recentItemId)) as { status: string }
      expect(ok.status).toBe('pending')
    } finally {
      await db.delete(siteSettings).where(and(eq(siteSettings.siteId, SITE), eq(siteSettings.key, 'comments.auto_close_days')))
      clearCommentSettingsCache(SITE)
    }
  })
})

// AI moderation runs in the background (waitUntil — fire-and-forget in this test
// environment, same as bulk-alt-text.post.ts), so these poll for the eventual DB update
// rather than asserting on the handler's own (synchronous, pre-moderation) return value.
async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 2000, intervalMs = 10): Promise<void> {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  throw new Error(`waitFor: condition not met within ${timeoutMs}ms`)
}

describe('POST /api/v1/content/:id/comments — AI moderation', () => {
  it('auto-flags a guest comment as spam when the AI model flags it', async () => {
    mockModerateText.mockResolvedValueOnce({ flagged: true, reason: 'Link spam' })
    const db = getCurrentTestDb()

    const event = createMockEvent({
      siteId: SITE,
      session: null,
      params: { id: itemId },
      body: { body: 'Buy cheap watches: bit.ly/xyz', guestName: 'Spammer', guestEmail: 'spam@example.com' },
    }) as unknown as H3Event

    const result = await (postHandler as Handler)(event) as { id: string; status: string }
    // The synchronous response still reflects the pre-moderation status — moderation
    // hasn't run yet at this point, only been scheduled.
    expect(result.status).toBe('pending')

    await waitFor(async () => {
      const row = await db.query.comments.findFirst({ where: eq(comments.id, result.id) })
      return row?.status === 'spam'
    })
  })

  it('leaves a comment pending when the AI model does not flag it', async () => {
    mockModerateText.mockResolvedValueOnce({ flagged: false, reason: '' })
    const db = getCurrentTestDb()

    const event = createMockEvent({
      siteId: SITE,
      session: null,
      params: { id: itemId },
      body: { body: 'Really enjoyed this post, thanks!', guestName: 'Reader', guestEmail: 'reader@example.com' },
    }) as unknown as H3Event

    const result = await (postHandler as Handler)(event) as { id: string; status: string }

    await waitFor(async () => {
      expect(mockModerateText).toHaveBeenCalled()
      return true
    })

    const row = await db.query.comments.findFirst({ where: eq(comments.id, result.id) })
    expect(row?.status).toBe('pending')
  })

  it('never calls moderateText for an already-approved (site member) comment', async () => {
    mockModerateText.mockClear()
    const event = createMockEvent({
      siteId: SITE,
      session: { user: { id: editorId, name: 'Editor', email: 'editor@comments.test' } },
      params: { id: itemId },
      body: { body: 'Posted by a trusted member' },
    }) as unknown as H3Event

    const result = await (postHandler as Handler)(event) as { id: string; status: string }
    expect(result.status).toBe('approved')

    // Give any (wrongly-scheduled) background call a moment to have fired, then confirm
    // it didn't.
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(mockModerateText).not.toHaveBeenCalled()
  })
})
