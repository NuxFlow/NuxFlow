import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedTier, seedSubscription, seedContentType, seedContentItem, seedMedia, seedSetting } from '../helpers/seed'
import { users, contentItems, media, subscriptions, userSiteRoles, auditLogs, comments, forms, formSubmissions } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import handler from '../../server/api/v1/account/index.delete'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { mockSignOut, mockStripeCancel } = vi.hoisted(() => ({
  mockSignOut: vi.fn().mockResolvedValue({ headers: { getSetCookie: () => [] } }),
  mockStripeCancel: vi.fn().mockResolvedValue({}),
}))

vi.mock('../../server/utils/better-auth', () => ({
  getOrCreateBetterAuth: async () => ({ api: { signOut: mockSignOut } }),
}))

vi.mock('../../server/utils/payments/stripe', () => ({
  StripeProvider: vi.fn().mockImplementation(function () {
    return { cancelSubscription: mockStripeCancel }
  }),
}))

const SITE_A = 'site-acct-del-a'
const SITE_B = 'site-acct-del-b'

type HandlerFn = (e: H3Event) => Promise<unknown>

function mkEvent(uid: string | null, siteId = SITE_A, signedInAt = new Date()) {
  return createMockEvent({
    siteId,
    session: uid ? { user: { id: uid, name: 'User', email: `${uid}@acct-del.test` }, session: { createdAt: signedInAt.toISOString() } } : null,
  }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE_A, domain: 'acct-del-a.localhost' })
  await seedSite(db, { id: SITE_B, domain: 'acct-del-b.localhost' })
  await seedSetting(db, SITE_A, 'payments.stripe_secret_key', 'sk_test_acct_del')
})

afterAll(teardownTestDb)

describe('DELETE /api/v1/account', () => {
  it('asks for a fresh sign-in when the session is over a day old', async () => {
    const uid = await seedUser(getCurrentTestDb(), { email: 'stale@acct-del.test' })
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
    await expect((handler as HandlerFn)(mkEvent(uid, SITE_A, old))).rejects.toMatchObject({ statusCode: 403, data: { code: 'reauth_required' } })
    expect(await getCurrentTestDb().query.users.findFirst({ where: (u, { eq }) => eq(u.id, uid) })).toBeDefined()
  })

  it('throws 401 when not authenticated', async () => {
    await expect((handler as HandlerFn)(mkEvent(null))).rejects.toMatchObject({ statusCode: 401 })
  })

  it('throws 403 for a super admin, without deleting the account', async () => {
    const db = getCurrentTestDb()
    const userId = await seedUser(db, { email: 'super@acct-del.test' })
    await seedRole(db, userId, SITE_A, 'super_admin')

    await expect((handler as HandlerFn)(mkEvent(userId))).rejects.toMatchObject({ statusCode: 403 })

    expect(await db.query.users.findFirst({ where: eq(users.id, userId) })).toBeDefined()
  })

  it('aborts, keeping the account, when another site\'s subscription can\'t be cancelled there', async () => {
    const db = getCurrentTestDb()
    const userId = await seedUser(db, { email: 'other-site-sub@acct-del.test' })
    await seedRole(db, userId, SITE_A, 'member')
    // SITE_B has no payment provider configured, so its subscription can't be cancelled.
    const tierId = await seedTier(db, SITE_B)
    await seedSubscription(db, SITE_B, userId, tierId, { status: 'active', provider: 'stripe', providerSubscriptionId: 'sub_other_site_fail' })

    await expect((handler as HandlerFn)(mkEvent(userId, SITE_A))).rejects.toThrow()
    expect(await db.query.users.findFirst({ where: eq(users.id, userId) })).toBeDefined()
  })

  it('cancels a subscription on another site with that site\'s own credentials', async () => {
    const db = getCurrentTestDb()
    const SITE_C = 'site-acct-del-c'
    await seedSite(db, { id: SITE_C, domain: 'acct-del-c.localhost' })
    await seedSetting(db, SITE_C, 'payments.stripe_secret_key', 'sk_test_site_c')
    const userId = await seedUser(db, { email: 'cross-site-sub@acct-del.test' })
    await seedRole(db, userId, SITE_A, 'member')
    const tierId = await seedTier(db, SITE_C)
    await seedSubscription(db, SITE_C, userId, tierId, { status: 'active', provider: 'stripe', providerSubscriptionId: 'sub_site_c_001' })
    mockStripeCancel.mockClear()

    await (handler as HandlerFn)(mkEvent(userId, SITE_A))

    expect(mockStripeCancel).toHaveBeenCalledWith('sub_site_c_001')
    const { StripeProvider } = await import('../../server/utils/payments/stripe')
    expect(vi.mocked(StripeProvider)).toHaveBeenLastCalledWith('sk_test_site_c')
    expect(await db.query.users.findFirst({ where: eq(users.id, userId) })).toBeUndefined()
  })

  it('refuses to delete the only admin of a site, naming it', async () => {
    const db = getCurrentTestDb()
    const SITE_D = 'site-acct-del-d'
    await seedSite(db, { id: SITE_D, domain: 'acct-del-d.localhost' })
    const userId = await seedUser(db, { email: 'sole-admin@acct-del.test' })
    await seedRole(db, userId, SITE_D, 'admin')

    await expect((handler as HandlerFn)(mkEvent(userId, SITE_A))).rejects.toMatchObject({
      statusCode: 409,
      data: { domains: ['acct-del-d.localhost'] },
    })
    expect(await db.query.users.findFirst({ where: eq(users.id, userId) })).toBeDefined()

    // With a second admin there, it goes ahead.
    const other = await seedUser(db, { email: 'second-admin@acct-del.test' })
    await seedRole(db, other, SITE_D, 'admin')
    await (handler as HandlerFn)(mkEvent(userId, SITE_A))
    expect(await db.query.users.findFirst({ where: eq(users.id, userId) })).toBeUndefined()
  })

  it('cancels an active subscription on the current site, then deletes the account', async () => {
    const db = getCurrentTestDb()
    const userId = await seedUser(db, { email: 'current-site-sub@acct-del.test' })
    await seedRole(db, userId, SITE_A, 'member')
    const tierId = await seedTier(db, SITE_A)
    await seedSubscription(db, SITE_A, userId, tierId, {
      status: 'active', provider: 'stripe', providerSubscriptionId: 'sub_acct_del_001',
    })

    mockStripeCancel.mockClear()
    const result = await (handler as HandlerFn)(mkEvent(userId, SITE_A))
    expect(result).toBeNull()
    expect(mockStripeCancel).toHaveBeenCalledWith('sub_acct_del_001')

    expect(await db.query.users.findFirst({ where: eq(users.id, userId) })).toBeUndefined()
  })

  it('skips the provider call for a free-tier subscription but still deletes the account', async () => {
    const db = getCurrentTestDb()
    const userId = await seedUser(db, { email: 'free-sub@acct-del.test' })
    await seedRole(db, userId, SITE_A, 'member')
    const tierId = await seedTier(db, SITE_A)
    await seedSubscription(db, SITE_A, userId, tierId, {
      status: 'active', provider: 'stripe', providerSubscriptionId: 'free_abc123',
    })

    mockStripeCancel.mockClear()
    await (handler as HandlerFn)(mkEvent(userId, SITE_A))
    expect(mockStripeCancel).not.toHaveBeenCalled()
    expect(await db.query.users.findFirst({ where: eq(users.id, userId) })).toBeUndefined()
  })

  it('calls Better Auth sign-out as a best-effort side effect', async () => {
    const db = getCurrentTestDb()
    const userId = await seedUser(db, { email: 'signout@acct-del.test' })
    await seedRole(db, userId, SITE_A, 'member')

    mockSignOut.mockClear()
    await (handler as HandlerFn)(mkEvent(userId, SITE_A))
    expect(mockSignOut).toHaveBeenCalledOnce()
  })

  it('does not fail the deletion when sign-out itself throws', async () => {
    const db = getCurrentTestDb()
    const userId = await seedUser(db, { email: 'signout-fails@acct-del.test' })
    await seedRole(db, userId, SITE_A, 'member')

    mockSignOut.mockRejectedValueOnce(new Error('boom'))
    await expect((handler as HandlerFn)(mkEvent(userId, SITE_A))).resolves.toBeNull()
    expect(await db.query.users.findFirst({ where: eq(users.id, userId) })).toBeUndefined()
  })

  it('cascades to remove site-role rows and anonymizes (not deletes) authored content and media', async () => {
    const db = getCurrentTestDb()
    const userId = await seedUser(db, { email: 'author@acct-del.test' })
    await seedRole(db, userId, SITE_A, 'editor')

    const typeId = await seedContentType(db, SITE_A)
    const itemId = await seedContentItem(db, SITE_A, typeId, { authorId: userId })
    const mediaId = await seedMedia(db, SITE_A, { uploadedBy: userId })

    await (handler as HandlerFn)(mkEvent(userId, SITE_A))

    expect(await db.query.users.findFirst({ where: eq(users.id, userId) })).toBeUndefined()
    expect(await db.query.userSiteRoles.findFirst({ where: and(eq(userSiteRoles.userId, userId), eq(userSiteRoles.siteId, SITE_A)) })).toBeUndefined()

    // Content and media the person created belong to the site, not solely to them —
    // they survive with their author/uploader reference nulled out (real D1 FK
    // "on delete set null"), not cascade-deleted.
    const item = await db.query.contentItems.findFirst({ where: eq(contentItems.id, itemId) })
    expect(item).toBeDefined()
    expect(item!.authorId).toBeNull()

    const mediaRow = await db.query.media.findFirst({ where: eq(media.id, mediaId) })
    expect(mediaRow).toBeDefined()
    expect(mediaRow!.uploadedBy).toBeNull()
  })

  it('redacts comment bodies and form submission data, not just the FK link (Article 17)', async () => {
    const db = getCurrentTestDb()
    const userId = await seedUser(db, { email: 'erasure@acct-del.test' })
    await seedRole(db, userId, SITE_A, 'member')

    const typeId = await seedContentType(db, SITE_A)
    const itemId = await seedContentItem(db, SITE_A, typeId)

    const commentId = ulid()
    await db.insert(comments).values({
      id: commentId, siteId: SITE_A, itemId, authorId: userId,
      body: 'This comment contains personal thoughts I typed myself.',
      status: 'approved',
    })

    const formId = ulid()
    await db.insert(forms).values({ id: formId, siteId: SITE_A, name: 'Contact', slug: `contact-${formId.toLowerCase()}`, fields: [], status: 'active' })
    const submissionId = ulid()
    await db.insert(formSubmissions).values({
      id: submissionId, formId, siteId: SITE_A, userId,
      data: { name: 'Real Name', email: 'real@example.com', message: 'Call me at 555-0100' },
      status: 'new',
    })

    await (handler as HandlerFn)(mkEvent(userId, SITE_A))

    const comment = await db.query.comments.findFirst({ where: eq(comments.id, commentId) })
    expect(comment).toBeDefined()
    expect(comment!.authorId).toBeNull()
    expect(comment!.body).toBe('[deleted]')

    const submission = await db.query.formSubmissions.findFirst({ where: eq(formSubmissions.id, submissionId) })
    expect(submission).toBeDefined()
    expect(submission!.userId).toBeNull()
    expect(submission!.data).toMatchObject({ redacted: true })
    expect(submission!.data).not.toHaveProperty('email')
    expect(submission!.data).not.toHaveProperty('message')
  })

  it('writes an audit log entry for the deletion', async () => {
    const db = getCurrentTestDb()
    const userId = await seedUser(db, { email: 'audited@acct-del.test' })
    await seedRole(db, userId, SITE_A, 'member')

    await (handler as HandlerFn)(mkEvent(userId, SITE_A))

    const log = await db.query.auditLogs.findFirst({
      where: and(eq(auditLogs.siteId, SITE_A), eq(auditLogs.resource, 'user'), eq(auditLogs.resourceId, userId)),
      orderBy: (l, { desc }) => [desc(l.createdAt)],
    })
    expect(log).toBeDefined()
    expect(log!.action).toBe('delete')

    // Confirms the cross-check in seedSubscription's sibling test doesn't leak
    // between tests (no leftover subscription rows for this iteration's user).
    expect(await db.query.subscriptions.findFirst({ where: eq(subscriptions.userId, userId) })).toBeUndefined()
  })
})
