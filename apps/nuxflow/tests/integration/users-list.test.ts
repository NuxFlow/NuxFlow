/**
 * Admin → Users list (GET /api/v1/users): one row per person with a pending promotion on
 * it, "last active", and withdrawing only an invitation (DELETE ?invitation=1). Plus the
 * activity stamp itself (touchSiteActivity).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { siteInvitations, userSiteRoles } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'
import type { SiteUsersResponse } from '../../shared/lib/team-types'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { default: listHandler } = await import('../../server/api/v1/users/index.get')
const { default: deleteHandler } = await import('../../server/api/v1/users/[id].delete')
const { pendingInvitationInsert } = await import('../../server/utils/invitations')
const { touchSiteActivity } = await import('../../server/utils/site-activity')

type Handler = (e: H3Event) => Promise<unknown>
const SITE = 'site-users-list-01'
let adminId: string
const db = () => getCurrentTestDb()

function asAdmin(opts: { params?: Record<string, string>; query?: Record<string, string> } = {}) {
  return createMockEvent({ siteId: SITE, session: { user: { id: adminId } }, ...opts }) as unknown as H3Event
}
async function list() {
  return ((await (listHandler as Handler)(asAdmin())) as SiteUsersResponse).users
}
const flush = () => new Promise(r => setTimeout(r, 20))

beforeAll(async () => {
  await initTestDb()
  await seedSite(db(), { id: SITE, domain: 'users-list.localhost' })
  adminId = await seedUser(db(), { email: 'admin@users-list.test' })
  await seedRole(db(), adminId, SITE, 'admin')
})
afterAll(teardownTestDb)

describe('GET /api/v1/users', () => {
  it('lists a member invited to the team once, with the invitation on their row', async () => {
    const id = await seedUser(db(), { email: 'member-up@users-list.test', emailVerified: false })
    await seedRole(db(), id, SITE, 'member')
    await pendingInvitationInsert(db(), { siteId: SITE, userId: id, role: 'editor', invitedBy: adminId })

    const rows = (await list()).filter(u => u.id === id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ role: 'member', invitation: { role: 'editor', expired: false } })
  })

  it('shows someone seen on the site as active, with when', async () => {
    const id = await seedUser(db(), { email: 'seen@users-list.test', emailVerified: false })
    await seedRole(db(), id, SITE, 'author')
    await db().update(userSiteRoles).set({ lastSeenAt: '2026-11-30T09:00:00.000Z' }).where(eq(userSiteRoles.userId, id))
    const row = (await list()).find(u => u.id === id)
    // No session and an unverified address used to make this look like an open invitation.
    expect(row).toMatchObject({ pending: false, lastActiveAt: '2026-11-30T09:00:00.000Z' })
  })
})

describe('DELETE /api/v1/users/:id?invitation=1', () => {
  it('withdraws only the invitation and keeps their role', async () => {
    const id = await seedUser(db(), { email: 'withdraw@users-list.test', emailVerified: false })
    await seedRole(db(), id, SITE, 'member')
    await pendingInvitationInsert(db(), { siteId: SITE, userId: id, role: 'author', invitedBy: adminId })

    await (deleteHandler as Handler)(asAdmin({ params: { id }, query: { invitation: '1' } }))

    expect(await db().query.siteInvitations.findFirst({ where: and(eq(siteInvitations.userId, id), eq(siteInvitations.siteId, SITE)) })).toBeUndefined()
    expect((await db().query.userSiteRoles.findFirst({ where: and(eq(userSiteRoles.userId, id), eq(userSiteRoles.siteId, SITE)) }))?.role).toBe('member')
  })

  it('404s when there is no invitation to withdraw', async () => {
    const id = await seedUser(db(), { email: 'no-invite@users-list.test' })
    await seedRole(db(), id, SITE, 'member')
    await expect((deleteHandler as Handler)(asAdmin({ params: { id }, query: { invitation: '1' } }))).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('touchSiteActivity', () => {
  it('stamps the role row once a day, and never while impersonating', async () => {
    const id = await seedUser(db(), { email: 'touch@users-list.test' })
    await seedRole(db(), id, SITE, 'editor')
    const lastSeen = async () => (await db().query.userSiteRoles.findFirst({ where: and(eq(userSiteRoles.userId, id), eq(userSiteRoles.siteId, SITE)) }))?.lastSeenAt

    const impersonated = createMockEvent({ siteId: SITE }) as unknown as H3Event
    impersonated.context.impersonatedBy = adminId
    touchSiteActivity(impersonated, id, SITE)
    await flush()
    expect(await lastSeen()).toBeNull()

    touchSiteActivity(createMockEvent({ siteId: SITE }) as unknown as H3Event, id, SITE)
    await flush()
    const first = await lastSeen()
    expect(first).toBeTruthy()

    // A second call the same day changes nothing.
    touchSiteActivity(createMockEvent({ siteId: SITE }) as unknown as H3Event, id, SITE)
    await flush()
    expect(await lastSeen()).toBe(first)
  })
})
