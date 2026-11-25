import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedRole, seedSite, seedUser } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
vi.mock('../../server/utils/security-alerts', () => ({
  alertRoleChanged: vi.fn(),
}))

const { default: patchUser } = await import('../../server/api/v1/users/[id].patch')
const { default: deleteUser } = await import('../../server/api/v1/users/[id].delete')
const { default: getAccount } = await import('../../server/api/v1/account/index.get')

type Handler = (e: H3Event) => Promise<unknown>
const TENANT = 'site-last-admin-tenant'
let adminA: string
let adminB: string

function ev(userId: string, opts: { params?: Record<string, string>; body?: unknown } = {}) {
  return createMockEvent({
    siteId: TENANT,
    session: { user: { id: userId, name: 'Admin', email: 'a@example.com' } },
    params: opts.params,
    body: opts.body,
  }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: TENANT, domain: 'tenant.test' })
  adminA = await seedUser(db, { email: 'admin-a@tenant.test' })
  adminB = await seedUser(db, { email: 'admin-b@tenant.test' })
  await seedRole(db, adminA, TENANT, 'admin')
  await seedRole(db, adminB, TENANT, 'admin')
})

afterAll(teardownTestDb)

describe('always keep at least one site admin & account email verification', () => {
  it('allows demoting a second admin, but never leaves a site with zero admins', async () => {
    // Two admins exist: adminA can demote adminB to editor (leaving adminA as sole admin).
    await expect((patchUser as Handler)(ev(adminA, { params: { id: adminB }, body: { role: 'editor' } })))
      .resolves.toMatchObject({ success: true })

    // adminA is now the sole admin and cannot demote or remove themselves.
    await expect((patchUser as Handler)(ev(adminA, { params: { id: adminA }, body: { role: 'editor' } })))
      .rejects.toMatchObject({ statusCode: 400 })
    await expect((deleteUser as Handler)(ev(adminA, { params: { id: adminA } })))
      .rejects.toMatchObject({ statusCode: 400 })
  })

  it('includes emailVerified on GET /api/v1/account', async () => {
    const res = await (getAccount as Handler)(ev(adminA)) as { profile: { emailVerified?: boolean } }
    expect(typeof res.profile.emailVerified).toBe('boolean')
  })
})
