/**
 * Accepting invitations (server/utils/invitations.ts) and the role writes around them:
 * never lowering a role, keeping invitations the plan can't fit, the pool password-age
 * check across both stored date forms, acceptance at sign-in, the super admin grant's
 * refusals, leftover invitations cleared by direct grants, and the last-admin write guard.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { accounts, hostingPlans, siteInvitations, sites, userSiteRoles } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSetting, seedSite, seedUser, seedRole } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
vi.mock('../../server/utils/rate-limit', () => ({ rateLimit: vi.fn().mockResolvedValue(undefined) }))

const { activatePendingInvitations, acceptInvitationsAtSignIn, isRoleUpgrade, pendingInvitationInsert } = await import('../../server/utils/invitations')
const { lastAdminGuard } = await import('../../server/utils/site-admins')
const { default: grantHandler } = await import('../../server/api/v1/users/[id]/super-admin.post')
const { default: patchHandler } = await import('../../server/api/v1/users/[id].patch')
const { clearHostingPlanCache } = await import('../../server/utils/hosting-plans')
const { clearHostingPlatformCache } = await import('../../server/utils/hosting-platform')

type Handler = (e: H3Event) => Promise<unknown>

const PRIMARY = 'site-inv-act-primary'
const SITE = 'site-inv-act-01'
const FULL = 'site-inv-act-full'
let superId: string
let adminId: string

const db = () => getCurrentTestDb()

async function invitation(userId: string, siteId: string, role: 'admin' | 'editor' | 'author' | 'viewer' | 'member', invitedBy: string | null = null) {
  await pendingInvitationInsert(db(), { siteId, userId, role, invitedBy })
}
async function roleOf(userId: string, siteId = SITE) {
  return (await db().query.userSiteRoles.findFirst({ where: and(eq(userSiteRoles.userId, userId), eq(userSiteRoles.siteId, siteId)) }))?.role
}
async function invitationOf(userId: string, siteId = SITE) {
  return db().query.siteInvitations.findFirst({ where: and(eq(siteInvitations.userId, userId), eq(siteInvitations.siteId, siteId)) })
}
function asSuperAdmin(targetId: string) {
  return createMockEvent({ siteId: PRIMARY, session: { user: { id: superId } }, params: { id: targetId } }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  await seedSite(db(), { id: PRIMARY, domain: 'inv-act-primary.localhost', isPrimary: true })
  await seedSite(db(), { id: SITE, domain: 'inv-act.localhost' })
  await seedSite(db(), { id: FULL, domain: 'inv-act-full.localhost' })
  superId = await seedUser(db(), { email: 'super@inv-act.test' })
  await seedRole(db(), superId, PRIMARY, 'super_admin')
  adminId = await seedUser(db(), { email: 'admin@inv-act.test' })
  await seedRole(db(), adminId, SITE, 'admin')
})
afterAll(teardownTestDb)

describe('isRoleUpgrade', () => {
  it('treats member as a visitor, not a step above viewer', () => {
    expect(isRoleUpgrade(null, 'viewer')).toBe(true)
    expect(isRoleUpgrade('member', 'viewer')).toBe(true)
    expect(isRoleUpgrade('viewer', 'member')).toBe(false)
    expect(isRoleUpgrade('editor', 'admin')).toBe(true)
    expect(isRoleUpgrade('admin', 'editor')).toBe(false)
    expect(isRoleUpgrade('editor', 'editor')).toBe(false)
    expect(isRoleUpgrade('super_admin', 'admin')).toBe(false)
  })
})

describe('activatePendingInvitations', () => {
  it('never lowers a role given since the invitation was sent', async () => {
    const id = await seedUser(db(), { email: 'promoted@inv-act.test', emailVerified: false })
    await invitation(id, SITE, 'viewer')
    await seedRole(db(), id, SITE, 'admin')

    const result = await activatePendingInvitations(db(), id)

    expect(await roleOf(id)).toBe('admin')
    expect(await invitationOf(id)).toBeUndefined()
    expect(result.accepted).toEqual([expect.objectContaining({ siteId: SITE, role: 'viewer', changed: false })])
  })

  it('never touches a super admin', async () => {
    const id = await seedUser(db(), { email: 'super-target@inv-act.test' })
    await invitation(id, SITE, 'editor')
    await seedRole(db(), id, SITE, 'super_admin')
    await activatePendingInvitations(db(), id)
    expect(await roleOf(id)).toBe('super_admin')
  })

  it('does not swap a team role for member', async () => {
    const id = await seedUser(db(), { email: 'viewer-member@inv-act.test' })
    await seedRole(db(), id, SITE, 'viewer')
    await invitation(id, SITE, 'member')
    await activatePendingInvitations(db(), id)
    expect(await roleOf(id)).toBe('viewer')
  })

  it('promotes a member to the invited team role', async () => {
    const id = await seedUser(db(), { email: 'member-up@inv-act.test', emailVerified: false })
    await seedRole(db(), id, SITE, 'member')
    await invitation(id, SITE, 'editor', adminId)
    const result = await activatePendingInvitations(db(), id)
    expect(await roleOf(id)).toBe('editor')
    expect(result.accepted).toEqual([{ siteId: SITE, role: 'editor', invitedBy: adminId, changed: true }])
  })

  it('keeps an invitation the plan has no room for, and reports it', async () => {
    await seedSetting(db(), PRIMARY, 'platform.hosting_enabled', true)
    clearHostingPlatformCache()
    const planId = ulid()
    await db().insert(hostingPlans).values({ id: planId, name: 'Tiny', maxTeamMembers: 1 })
    await db().update(sites).set({ hostingPlanId: planId }).where(eq(sites.id, FULL))
    clearHostingPlanCache()
    const ownerId = await seedUser(db(), { email: 'owner@inv-act-full.test' })
    await seedRole(db(), ownerId, FULL, 'admin')
    const id = await seedUser(db(), { email: 'no-room@inv-act.test', emailVerified: false })
    await invitation(id, FULL, 'editor')

    const result = await activatePendingInvitations(db(), id)

    expect(result.accepted).toEqual([])
    expect(result.heldForPlan).toEqual([{ siteId: FULL, role: 'editor' }])
    expect(await roleOf(id, FULL)).toBeUndefined()
    expect(await invitationOf(id, FULL)).toBeDefined()
  })

  it('compares the password\'s age with the invitation as times, whatever form each is stored in', async () => {
    const id = await seedUser(db(), { email: 'pool-age@inv-act.test' })
    await invitation(id, SITE, 'author')
    // Issued at 12:00 UTC in D1's own form; the password was set at 10:00 the same day (ISO).
    await db().update(siteInvitations).set({ createdAt: '2026-12-05 12:00:00' }).where(eq(siteInvitations.userId, id))
    // As text, "2026-12-05T10:00…" sorts after "2026-12-05 12:00…" — this used to pass.
    expect((await activatePendingInvitations(db(), id, '2026-12-05T10:00:00.000Z')).accepted).toEqual([])
    expect(await roleOf(id)).toBeUndefined()
    // A password set after the invitation was issued accepts it.
    expect((await activatePendingInvitations(db(), id, '2026-12-05T13:00:00.000Z')).accepted).toHaveLength(1)
    expect(await roleOf(id)).toBe('author')
  })

  it('moves the issue time on a re-invite, so the password-age check follows the newest invitation', async () => {
    const id = await seedUser(db(), { email: 'reinvite@inv-act.test' })
    await invitation(id, SITE, 'author')
    await db().update(siteInvitations).set({ createdAt: '2020-01-01 00:00:00' }).where(eq(siteInvitations.userId, id))
    await invitation(id, SITE, 'editor')
    const row = await invitationOf(id)
    expect(new Date(row!.createdAt).getUTCFullYear()).toBeGreaterThan(2020)
  })
})

describe('acceptInvitationsAtSignIn', () => {
  it('does nothing for an unverified address', async () => {
    const id = await seedUser(db(), { email: 'unverified-sign-in@inv-act.test', emailVerified: false })
    await invitation(id, SITE, 'editor')
    expect((await acceptInvitationsAtSignIn(db(), id)).accepted).toEqual([])
    expect(await roleOf(id)).toBeUndefined()
  })

  it('accepts for a verified address whose password was set after the invitation', async () => {
    const id = await seedUser(db(), { email: 'verified-sign-in@inv-act.test' })
    await invitation(id, SITE, 'editor')
    await db().update(accounts).set({ updatedAt: new Date(Date.now() + 60_000).toISOString() }).where(eq(accounts.userId, id))
    expect((await acceptInvitationsAtSignIn(db(), id)).accepted).toHaveLength(1)
    expect(await roleOf(id)).toBe('editor')
  })

  it('refuses when the password is older than the invitation (someone else may have set it)', async () => {
    const id = await seedUser(db(), { email: 'old-password@inv-act.test' })
    await db().update(accounts).set({ updatedAt: '2020-01-01T00:00:00.000Z' }).where(eq(accounts.userId, id))
    await invitation(id, SITE, 'editor')
    expect((await acceptInvitationsAtSignIn(db(), id)).accepted).toEqual([])
  })

  it('accepts for an account with no password at all (Google/GitHub, passkey)', async () => {
    const id = await seedUser(db(), { email: 'no-password@inv-act.test' })
    await db().delete(accounts).where(eq(accounts.userId, id))
    await invitation(id, SITE, 'viewer')
    expect((await acceptInvitationsAtSignIn(db(), id)).accepted).toHaveLength(1)
  })
})

describe('POST /api/v1/users/:id/super-admin', () => {
  it('refuses someone with only a pending invitation', async () => {
    const id = await seedUser(db(), { email: 'pending-super@inv-act.test', emailVerified: false })
    await invitation(id, PRIMARY, 'editor')
    await expect((grantHandler as Handler)(asSuperAdmin(id))).rejects.toMatchObject({ statusCode: 409 })
    expect(await roleOf(id, PRIMARY)).toBeUndefined()
  })

  it('refuses a self-registered member whose address isn\'t confirmed', async () => {
    const id = await seedUser(db(), { email: 'squat-super@inv-act.test', emailVerified: false })
    await seedRole(db(), id, PRIMARY, 'member')
    await expect((grantHandler as Handler)(asSuperAdmin(id))).rejects.toMatchObject({ statusCode: 409 })
    expect(await roleOf(id, PRIMARY)).toBe('member')
  })

  it('clears a leftover invitation when it grants', async () => {
    const id = await seedUser(db(), { email: 'editor-super@inv-act.test' })
    await seedRole(db(), id, PRIMARY, 'editor')
    await invitation(id, PRIMARY, 'viewer')
    await (grantHandler as Handler)(asSuperAdmin(id))
    expect(await roleOf(id, PRIMARY)).toBe('super_admin')
    expect(await invitationOf(id, PRIMARY)).toBeUndefined()
  })
})

describe('direct role writes', () => {
  it('a role change clears an invitation still waiting for that person', async () => {
    const id = await seedUser(db(), { email: 'patched@inv-act.test' })
    await seedRole(db(), id, SITE, 'author')
    await invitation(id, SITE, 'viewer')
    await (patchHandler as Handler)(createMockEvent({ siteId: SITE, session: { user: { id: adminId } }, params: { id }, body: { role: 'editor' } }) as unknown as H3Event)
    expect(await roleOf(id)).toBe('editor')
    expect(await invitationOf(id)).toBeUndefined()
  })

  it('the last-admin guard refuses the write when only one admin is left', async () => {
    const siteId = 'site-inv-act-guard'
    await seedSite(db(), { id: siteId, domain: 'inv-act-guard.localhost' })
    const a = await seedUser(db(), { email: 'a@inv-act-guard.test' })
    const b = await seedUser(db(), { email: 'b@inv-act-guard.test' })
    await seedRole(db(), a, siteId, 'admin')
    await seedRole(db(), b, siteId, 'admin')
    const demote = (userId: string) => db().update(userSiteRoles).set({ role: 'editor' })
      .where(and(eq(userSiteRoles.userId, userId), eq(userSiteRoles.siteId, siteId), lastAdminGuard(siteId)))
      .returning({ id: userSiteRoles.id })
    // Two admins "at once": the first demotion goes through, the second finds one admin left.
    expect(await demote(a)).toHaveLength(1)
    expect(await demote(b)).toHaveLength(0)
    expect(await roleOf(b, siteId)).toBe('admin')
  })
})
