/**
 * "Leave this site" (DELETE /api/v1/users/<own id>?leave=1) and the last admin handing the
 * site over (handOverTo).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { apiKeys, auditLogs, subscriptions, userSiteRoles } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedTier, seedSubscription } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { default: deleteHandler } = await import('../../server/api/v1/users/[id].delete')

type Handler = (e: H3Event) => Promise<unknown>
const db = () => getCurrentTestDb()
let n = 0

function leave(siteId: string, userId: string, query: Record<string, string> = {}, targetId = userId) {
  return (deleteHandler as Handler)(createMockEvent({
    siteId,
    session: { user: { id: userId } },
    params: { id: targetId },
    query: { leave: '1', ...query },
  }) as unknown as H3Event)
}

async function site() {
  const id = `site-leave-${++n}`
  await seedSite(db(), { id, domain: `leave-${n}.localhost` })
  return id
}
async function person(siteId: string, role: string, opts: { emailVerified?: boolean } = {}) {
  const id = await seedUser(db(), { email: `p${++n}@leave.test`, emailVerified: opts.emailVerified ?? true })
  await seedRole(db(), id, siteId, role)
  return id
}
const roleOf = async (userId: string, siteId: string) =>
  (await db().query.userSiteRoles.findFirst({ where: and(eq(userSiteRoles.userId, userId), eq(userSiteRoles.siteId, siteId)) }))?.role

beforeAll(initTestDb)
afterAll(teardownTestDb)

describe('leaving a site', () => {
  it('lets an editor leave: role and API keys go, the account stays, admins are told', async () => {
    const s = await site()
    const admin = await person(s, 'admin')
    const editor = await person(s, 'editor')
    await db().insert(apiKeys).values({ id: `key-${n}`, userId: editor, siteId: s, name: 'k', keyHash: `h${n}`, keyPrefix: 'nf_', scopes: '[]' })

    expect(await leave(s, editor)).toMatchObject({ left: true })
    expect(await roleOf(editor, s)).toBeUndefined()
    expect(await db().query.apiKeys.findFirst({ where: eq(apiKeys.userId, editor) })).toBeUndefined()
    expect(await db().query.users.findFirst({ where: (u, { eq }) => eq(u.id, editor) })).toBeDefined()
    expect((await db().query.auditLogs.findFirst({ where: and(eq(auditLogs.siteId, s), eq(auditLogs.action, 'leave')) }))?.resourceId).toBe(editor)
    await new Promise(r => setTimeout(r, 20))
    const note = await db().query.notifications.findFirst({ where: (t, { and, eq }) => and(eq(t.userId, admin), eq(t.type, 'team.left')) })
    expect(note?.title).toContain('left the site')
  })

  it("refuses to remove someone else through the leave link", async () => {
    const s = await site()
    await person(s, 'admin')
    const a = await person(s, 'editor')
    const b = await person(s, 'editor')
    await expect(leave(s, a, {}, b)).rejects.toMatchObject({ statusCode: 403 })
    expect(await roleOf(b, s)).toBe('editor')
  })

  it('refuses a super admin', async () => {
    const s = await site()
    await person(s, 'admin')
    const boss = await person(s, 'super_admin')
    await expect(leave(s, boss)).rejects.toMatchObject({ statusCode: 409 })
  })

  it('makes a member cancel a paid membership first, and ends a free one with the role', async () => {
    const s = await site()
    await person(s, 'admin')
    const tier = await seedTier(db(), s)
    const payer = await person(s, 'member')
    await seedSubscription(db(), s, payer, tier)
    await expect(leave(s, payer)).rejects.toMatchObject({ statusCode: 409, data: { code: 'active_membership' } })

    // Already set to end at the period's close: fine.
    await db().update(subscriptions).set({ cancelAtPeriodEnd: true }).where(eq(subscriptions.userId, payer))
    await leave(s, payer)
    expect(await roleOf(payer, s)).toBeUndefined()

    const free = await person(s, 'member')
    await seedSubscription(db(), s, free, tier, { providerSubscriptionId: `free_${n}` })
    await leave(s, free)
    expect((await db().query.subscriptions.findFirst({ where: eq(subscriptions.userId, free) }))?.status).toBe('cancelled')
  })

  it('lets one of two admins leave without handing over', async () => {
    const s = await site()
    await person(s, 'admin')
    const second = await person(s, 'admin')
    await leave(s, second)
    expect(await roleOf(second, s)).toBeUndefined()
  })
})

describe('the last admin handing over', () => {
  it('is refused without someone to hand over to', async () => {
    const s = await site()
    const admin = await person(s, 'admin')
    await expect(leave(s, admin)).rejects.toMatchObject({ statusCode: 409, data: { code: 'last_admin' } })
    expect(await roleOf(admin, s)).toBe('admin')
  })

  it('makes the chosen team member admin, then leaves', async () => {
    const s = await site()
    const admin = await person(s, 'admin')
    const editor = await person(s, 'editor')
    expect(await leave(s, admin, { handOverTo: editor })).toEqual({ left: true, handedOverTo: editor })
    expect(await roleOf(editor, s)).toBe('admin')
    expect(await roleOf(admin, s)).toBeUndefined()
  })

  it("won't hand over to a member, someone not on the site, or an account nobody has claimed", async () => {
    const s = await site()
    const admin = await person(s, 'admin')
    const member = await person(s, 'member')
    const outsider = await seedUser(db(), { email: `out${++n}@leave.test` })
    const unclaimed = await person(s, 'viewer', { emailVerified: false })
    for (const target of [member, outsider, unclaimed, admin]) {
      await expect(leave(s, admin, { handOverTo: target })).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(await roleOf(admin, s)).toBe('admin')
    expect(await roleOf(unclaimed, s)).toBe('viewer')
  })

  it("doesn't let anyone but an admin hand the site over", async () => {
    const s = await site()
    await person(s, 'admin')
    const editor = await person(s, 'editor')
    const author = await person(s, 'author')
    await expect(leave(s, editor, { handOverTo: author })).rejects.toMatchObject({ statusCode: 403 })
    expect(await roleOf(author, s)).toBe('author')
  })
})
