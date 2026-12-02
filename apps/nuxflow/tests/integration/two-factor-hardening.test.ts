/**
 * Two-step sign-in hardening:
 * - Super-admin 2FA recovery (`POST /api/v1/users/:id/reset-two-factor`)
 * - Per-site "Require two-step sign-in for staff" policy (`auth.require_staff_2fa`)
 * - Team 2FA/passkey status in `GET /api/v1/users`
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'
import { passkeys, twoFactors, users } from '@nuxflow/db/schema'
import { eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import type * as CfEnv from '../../server/utils/cf-env'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
vi.mock('../../server/utils/cf-env', async importOriginal => ({
  ...(await importOriginal<typeof CfEnv>()),
  waitUntil: (_e: unknown, p: Promise<unknown>) => { void p },
}))
vi.mock('../../server/utils/edge-cache', async importOriginal => ({
  ...(await importOriginal<object>()),
  purgeAllPublicPages: vi.fn().mockResolvedValue(undefined),
  purgeEdgeCache: vi.fn().mockResolvedValue(undefined),
}))

const { default: resetTwoFactor } = await import('../../server/api/v1/users/[id]/reset-two-factor.post')
const { default: listUsers } = await import('../../server/api/v1/users/index.get')
const { default: getMe } = await import('../../server/api/v1/users/me.get')
const { default: patchSettings } = await import('../../server/api/v1/settings/index.patch')
const { requireAuth, requireSuperAdmin } = await import('../../server/utils/permissions')
const { isSiteStaff } = await import('../../server/utils/page-password')
const { clearSettingsCache } = await import('../../server/utils/settings')

const SITE = 'site-2fa-01'
let superAdminId: string
let adminId: string
let editorId: string
let authorId: string

type Handler = (e: H3Event) => Promise<unknown>

function ev(uid: string, opts?: { body?: unknown; params?: Record<string, string> }) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: uid, name: 'U', email: `${uid}@tfa.test` } },
    body: opts?.body,
    params: opts?.params,
  }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'tfa.localhost', isPrimary: true })
  superAdminId = await seedUser(db, { email: 'super@tfa.test', name: 'Super' })
  adminId = await seedUser(db, { email: 'admin@tfa.test', name: 'Admin' })
  editorId = await seedUser(db, { email: 'editor@tfa.test', name: 'Editor' })
  authorId = await seedUser(db, { email: 'author@tfa.test', name: 'Author' })

  await seedRole(db, superAdminId, SITE, 'super_admin')
  await seedRole(db, adminId, SITE, 'admin')
  await seedRole(db, editorId, SITE, 'editor')
  await seedRole(db, authorId, SITE, 'author')
})

afterAll(teardownTestDb)

describe('POST /api/v1/users/:id/reset-two-factor', () => {
  it('refuses plain admins and self-targets', async () => {
    await expect((resetTwoFactor as Handler)(ev(adminId, { params: { id: editorId } }))).rejects.toMatchObject({ statusCode: 403 })
    await expect((resetTwoFactor as Handler)(ev(superAdminId, { params: { id: superAdminId } }))).rejects.toMatchObject({ statusCode: 400 })
  })

  it('clears two_factor secrets and disables twoFactorEnabled for super admin', async () => {
    const db = getCurrentTestDb()
    await db.update(users).set({ twoFactorEnabled: true }).where(eq(users.id, editorId))
    await db.insert(twoFactors).values({
      id: ulid(),
      userId: editorId,
      secret: 'encrypted-secret',
      backupCodes: 'encrypted-codes',
    })

    const res = await (resetTwoFactor as Handler)(ev(superAdminId, { params: { id: editorId } })) as { success: boolean; wasEnabled: boolean }
    expect(res).toEqual({ success: true, wasEnabled: true })

    const updated = await db.query.users.findFirst({ where: eq(users.id, editorId), columns: { twoFactorEnabled: true } })
    expect(updated?.twoFactorEnabled).toBe(false)
    const rows = await db.select().from(twoFactors).where(eq(twoFactors.userId, editorId))
    expect(rows).toHaveLength(0)
  })
})

describe('auth.require_staff_2fa policy', () => {
  it('blocks enabling the policy if the acting admin lacks 2FA or a passkey', async () => {
    await expect(
      (patchSettings as Handler)(ev(adminId, { body: { settings: { 'auth.require_staff_2fa': 'true' } } })),
    ).rejects.toMatchObject({ statusCode: 422 })
  })

  it('allows enabling once the admin has 2FA, blocks unprotected editors, and allows passkey/2FA users', async () => {
    const db = getCurrentTestDb()
    await db.update(users).set({ twoFactorEnabled: true }).where(eq(users.id, adminId))

    await (patchSettings as Handler)(ev(adminId, { body: { settings: { 'auth.require_staff_2fa': 'true' } } }))
    clearSettingsCache()

    // Admin with 2FA passes requireAuth and sees requiresTwoFactorSetup: false
    await expect(requireAuth(ev(adminId))).resolves.toMatchObject({ userId: adminId, role: 'admin' })
    const adminMe = await (getMe as Handler)(ev(adminId)) as { requiresTwoFactorSetup: boolean }
    expect(adminMe.requiresTwoFactorSetup).toBe(false)

    // Editor without 2FA or passkey is blocked on requireAuth and flagged in /users/me
    await expect(requireAuth(ev(editorId))).rejects.toMatchObject({ statusCode: 403, data: { code: 'STAFF_2FA_REQUIRED' } })
    const editorMe = await (getMe as Handler)(ev(editorId)) as { requiresTwoFactorSetup: boolean }
    expect(editorMe.requiresTwoFactorSetup).toBe(true)

    // Author without 2FA is still allowed (policy applies to editor+ only)
    await expect(requireAuth(ev(authorId))).resolves.toMatchObject({ userId: authorId, role: 'author' })

    // Adding a passkey satisfies the policy for the editor
    await db.insert(passkeys).values({
      id: ulid(),
      userId: editorId,
      credentialID: `cred-${ulid()}`,
      publicKey: 'pk',
      counter: 0,
      deviceType: 'singleDevice',
      backedUp: false,
    })
    await expect(requireAuth(ev(editorId))).resolves.toMatchObject({ userId: editorId, role: 'editor' })
    const editorMeAfter = await (getMe as Handler)(ev(editorId)) as { requiresTwoFactorSetup: boolean }
    expect(editorMeAfter.requiresTwoFactorSetup).toBe(false)
  })
})

describe('GET /api/v1/users security flags', () => {
  it('returns twoFactorEnabled and hasPasskey for site users', async () => {
    const { users: list } = await (listUsers as Handler)(ev(adminId)) as {
      users: Array<{ id: string; twoFactorEnabled?: boolean; hasPasskey?: boolean }>
    }
    expect(list.find(u => u.id === adminId)).toMatchObject({ twoFactorEnabled: true, hasPasskey: false })
    expect(list.find(u => u.id === editorId)).toMatchObject({ twoFactorEnabled: false, hasPasskey: true })
    expect(list.find(u => u.id === authorId)).toMatchObject({ twoFactorEnabled: false, hasPasskey: false })
  })
})

describe('requireSuperAdmin and isSiteStaff 2FA / pool hardening', () => {
  it('requireSuperAdmin rejects when running on a member pool (CONTROL_PLANE bound)', async () => {
    const poolEvent = ev(superAdminId) as unknown as { context: Record<string, unknown> }
    poolEvent.context.cloudflare = { env: { CONTROL_PLANE: {} } }
    await expect(requireSuperAdmin(poolEvent as unknown as H3Event)).rejects.toMatchObject({ statusCode: 403 })
  })

  it('requireSuperAdmin enforces STAFF_2FA_REQUIRED when super admin lacks 2FA or passkey', async () => {
    const db = getCurrentTestDb()
    const no2faSuperId = await seedUser(db, { email: 'no2fa-super@tfa.test' })
    await seedRole(db, no2faSuperId, SITE, 'super_admin')
    // Enable auth.require_staff_2fa via adminId (who has 2FA).
    await (patchSettings as Handler)(ev(adminId, { body: { settings: { 'auth.require_staff_2fa': 'true' } } }))
    await expect(requireSuperAdmin(ev(no2faSuperId))).rejects.toMatchObject({
      statusCode: 403,
      data: { code: 'STAFF_2FA_REQUIRED' },
    })
  })

  it('isSiteStaff returns false when auth.require_staff_2fa is on and editor+ lacks 2FA/passkey', async () => {
    const db = getCurrentTestDb()
    const no2faEditorId = await seedUser(db, { email: 'no2fa-editor@tfa.test' })
    await seedRole(db, no2faEditorId, SITE, 'editor')
    await (patchSettings as Handler)(ev(adminId, { body: { settings: { 'auth.require_staff_2fa': 'true' } } }))
    expect(await isSiteStaff(ev(no2faEditorId), SITE)).toBe(false)
    expect(await isSiteStaff(ev(editorId), SITE)).toBe(true)
  })
})
