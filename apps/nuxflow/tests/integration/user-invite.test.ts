import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { accounts, emailLog, passkeys, sessions, siteInvitations, userSiteRoles, users } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

vi.mock('../../server/utils/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(undefined),
}))

const mockSendEmail = vi.fn().mockResolvedValue(undefined)
vi.mock('../../server/utils/email-template', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, sendTemplatedEmail: (...args: unknown[]) => mockSendEmail(...args) }
})

// Argon2 at production cost is slow and irrelevant to what's under test here.
vi.mock('../../server/utils/pw', () => ({
  nuxflowPasswordHasher: {
    hash: async (password: string) => `hashed:${password}`,
    verify: async ({ hash, password }: { hash: string; password: string }) => hash === `hashed:${password}`,
  },
}))

const mockRequestPasswordReset = vi.fn().mockResolvedValue(undefined)
vi.mock('../../server/utils/better-auth', () => ({
  getOrCreateBetterAuth: async () => ({
    // findOrCreateUserAccount() creates the user row through Better Auth's internal
    // adapter — no password, no session.
    $context: Promise.resolve({
      internalAdapter: {
        createUser: async (data: { name: string; email: string; emailVerified: boolean }, _source: { method: string }) => {
          const id = ulid()
          await getCurrentTestDb().insert(users).values({ id, ...data })
          return { id, ...data }
        },
      },
    }),
    api: {
      requestPasswordReset: mockRequestPasswordReset,
    },
  }),
  clearBetterAuthCache: vi.fn(),
}))

const { default: inviteHandler } = await import('../../server/api/v1/users/index.post')
const { activatePendingInvitations } = await import('../../server/utils/invitations')
const { currentInviteEmail } = await import('../../server/utils/invite-email')

const SITE = 'site-invite-01'
const OTHER_SITE = 'site-invite-02'
let adminId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'invite.localhost' })
  await seedSite(db, { id: OTHER_SITE, domain: 'invite2.localhost' })
  adminId = await seedUser(db, { email: 'admin@invite.test', name: 'Admin' })
  await seedRole(db, adminId, SITE, 'admin')
})
afterAll(teardownTestDb)
beforeEach(() => {
  mockRequestPasswordReset.mockClear()
  mockSendEmail.mockClear()
})

type Handler = (e: H3Event) => Promise<unknown>

function invite(email: string, role = 'admin') {
  return (inviteHandler as Handler)(createMockEvent({
    siteId: SITE,
    session: { user: { id: adminId, name: 'Admin', email: 'admin@invite.test' } },
    body: { name: 'Invitee', email, role },
  }) as unknown as H3Event)
}

/** An account someone registered for an address, with a password and passkey they control. */
async function seedPreRegistered(email: string, opts: { emailVerified?: boolean } = {}) {
  const db = getCurrentTestDb()
  const id = await seedUser(db, { email, name: 'Squatter', emailVerified: opts.emailVerified ?? false })
  // seedUser already created the credential account — give it a password "they" know.
  await db.update(accounts).set({ password: 'hashed:attacker-knows-this' }).where(eq(accounts.userId, id))
  await db.insert(sessions).values({
    id: ulid(), userId: id, token: `tok-${id}`, expiresAt: new Date(Date.now() + 86_400_000),
  } as typeof sessions.$inferInsert)
  await db.insert(passkeys).values({
    id: ulid(), userId: id, publicKey: 'pk', credentialID: `cred-${id}`, counter: 0, deviceType: 'singleDevice', backedUp: false,
  } as typeof passkeys.$inferInsert)
  return id
}

describe('POST /api/v1/users — inviting an address that already has an account', () => {
  // Pre-registration ("pre-hijacking"): someone creates an account for a colleague's
  // address before the colleague is invited. The invite must not attach its role to an
  // account whose creator never proved they own the mailbox.
  it('holds the role as a pending invitation for an unverified, never-vouched-for account — without touching the account', async () => {
    const db = getCurrentTestDb()
    const squatterId = await seedPreRegistered('new-hire@invite.test')

    await invite('new-hire@invite.test')

    // Nothing about the existing account changes: it may just as well be a real person's
    // account on another site, and one tenant inviting an address must never lock its
    // owner out (an earlier version revoked sessions and scrambled the password here).
    const cred = await db.query.accounts.findFirst({ where: eq(accounts.userId, squatterId) })
    expect(cred!.password).toBe('hashed:attacker-knows-this')
    expect(await db.query.sessions.findMany({ where: eq(sessions.userId, squatterId) })).toHaveLength(1)
    expect(await db.query.passkeys.findMany({ where: eq(passkeys.userId, squatterId) })).toHaveLength(1)

    // …and it gets no role yet — whoever set its password could be anyone.
    expect(await db.query.userSiteRoles.findFirst({
      where: and(eq(userSiteRoles.userId, squatterId), eq(userSiteRoles.siteId, SITE)),
    })).toBeUndefined()
    const invitation = await db.query.siteInvitations.findFirst({
      where: and(eq(siteInvitations.userId, squatterId), eq(siteInvitations.siteId, SITE)),
    })
    expect(invitation?.role).toBe('admin')

    // The mailbox owner accepts through the set-password link, worded as an invitation.
    expect(mockRequestPasswordReset).toHaveBeenCalledWith({
      body: { email: 'new-hire@invite.test', redirectTo: `/reset-password?${new URLSearchParams({ site: SITE, purpose: 'invite' })}` },
    })
    expect(mockSendEmail).not.toHaveBeenCalled()
  })

  it('turns the invitation into the role once the password reset completes (onPasswordReset)', async () => {
    const db = getCurrentTestDb()
    const id = await seedPreRegistered('accepts@invite.test')
    await invite('accepts@invite.test')

    const activated = await activatePendingInvitations(db, id)

    expect(activated.accepted.map(a => a.siteId)).toEqual([SITE])
    const role = await db.query.userSiteRoles.findFirst({ where: and(eq(userSiteRoles.userId, id), eq(userSiteRoles.siteId, SITE)) })
    expect(role?.role).toBe('admin')
    expect(await db.query.siteInvitations.findMany({ where: eq(siteInvitations.userId, id) })).toHaveLength(0)
  })

  it('never activates an expired invitation', async () => {
    const db = getCurrentTestDb()
    const id = await seedPreRegistered('too-late@invite.test')
    await invite('too-late@invite.test')
    await db.update(siteInvitations).set({ expiresAt: '2000-01-01T00:00:00.000Z' }).where(eq(siteInvitations.userId, id))

    expect((await activatePendingInvitations(db, id)).accepted).toEqual([])
    expect(await db.query.userSiteRoles.findFirst({ where: and(eq(userSiteRoles.userId, id), eq(userSiteRoles.siteId, SITE)) })).toBeUndefined()
  })

  // Self-registration only ever grants 'member', so it doesn't count as proof either.
  it('also holds a pending invitation for an unverified account that only holds a self-registered member role elsewhere', async () => {
    const db = getCurrentTestDb()
    const id = await seedPreRegistered('member-elsewhere@invite.test')
    await seedRole(db, id, OTHER_SITE, 'member')

    await invite('member-elsewhere@invite.test')

    const cred = await db.query.accounts.findFirst({ where: eq(accounts.userId, id) })
    expect(cred!.password).toBe('hashed:attacker-knows-this')
    expect(await db.query.siteInvitations.findFirst({ where: and(eq(siteInvitations.userId, id), eq(siteInvitations.siteId, SITE)) })).toBeDefined()
    expect(mockRequestPasswordReset).toHaveBeenCalled()
  })

  it('leaves a verified account untouched and just notifies it', async () => {
    const db = getCurrentTestDb()
    const id = await seedPreRegistered('verified@invite.test', { emailVerified: true })

    await invite('verified@invite.test', 'editor')

    const cred = await db.query.accounts.findFirst({ where: eq(accounts.userId, id) })
    expect(cred!.password).toBe('hashed:attacker-knows-this')
    expect(await db.query.sessions.findMany({ where: eq(sessions.userId, id) })).toHaveLength(1)
    expect(mockRequestPasswordReset).not.toHaveBeenCalled()
    expect(mockSendEmail).toHaveBeenCalled()
  })

  // Long-standing team accounts predate email verification (every such row is still
  // emailVerified=false), but a staff role granted by an admin already vouches for them.
  it('leaves an existing staff member on another site untouched', async () => {
    const db = getCurrentTestDb()
    const id = await seedPreRegistered('staff-elsewhere@invite.test')
    await seedRole(db, id, OTHER_SITE, 'editor')

    await invite('staff-elsewhere@invite.test', 'author')

    const cred = await db.query.accounts.findFirst({ where: eq(accounts.userId, id) })
    expect(cred!.password).toBe('hashed:attacker-knows-this')
    expect(mockRequestPasswordReset).not.toHaveBeenCalled()
  })

  it('does not touch an account that is already a member of this site (409 first)', async () => {
    const db = getCurrentTestDb()
    const id = await seedPreRegistered('already-here@invite.test')
    await seedRole(db, id, SITE, 'member')

    await expect(invite('already-here@invite.test')).rejects.toMatchObject({ statusCode: 409 })

    const cred = await db.query.accounts.findFirst({ where: eq(accounts.userId, id) })
    expect(cred!.password).toBe('hashed:attacker-knows-this')
  })

  it('creates a brand-new account, holds the role as an invitation and sends the set-password email', async () => {
    const res = await invite('brand-new@invite.test', 'editor') as { pending: boolean; emailKind: string }
    const db = getCurrentTestDb()
    const created = await db.query.users.findFirst({ where: eq(users.email, 'brand-new@invite.test') })
    expect(created).toBeTruthy()
    expect(mockRequestPasswordReset).toHaveBeenCalledWith({ body: expect.objectContaining({ email: 'brand-new@invite.test' }) })
    // Granted when they accept, like any other invitation — so it can expire or be declined.
    expect(await db.query.userSiteRoles.findFirst({ where: and(eq(userSiteRoles.userId, created!.id), eq(userSiteRoles.siteId, SITE)) })).toBeUndefined()
    expect((await db.query.siteInvitations.findFirst({ where: and(eq(siteInvitations.userId, created!.id), eq(siteInvitations.siteId, SITE)) }))?.role).toBe('editor')
    expect(res).toMatchObject({ pending: true, emailKind: 'invitation' })
  })

  it('sends the invitation with who sent it, the role, the typed name and a decline link', async () => {
    let seen: unknown
    mockRequestPasswordReset.mockImplementationOnce(async () => { seen = currentInviteEmail() })
    await invite('details@invite.test', 'author')
    expect(seen).toMatchObject({ name: 'Invitee', inviterName: 'Admin', role: 'author' })
    expect((seen as { declineUrl: string }).declineUrl).toMatch(/\/invitation\?id=[0-9A-Z]+&token=[0-9a-f]{64}$/)
  })

  it('tells an existing account who added them and as what', async () => {
    await seedPreRegistered('added@invite.test', { emailVerified: true })
    const res = await invite('added@invite.test', 'editor') as { pending: boolean; emailKind: string }
    expect(res).toMatchObject({ pending: false, emailKind: 'added' })
    const paragraphs = (mockSendEmail.mock.calls[0]![1] as { template: { paragraphs: string[] } }).template.paragraphs
    expect(paragraphs.join(' ')).toContain('Admin has added you to')
    expect(paragraphs.join(' ')).toContain('as an Editor')
  })

  it('leaves no session behind for the new invitee, so they show as invited until they accept', async () => {
    await invite('no-session@invite.test')
    const db = getCurrentTestDb()
    const u = await db.query.users.findFirst({ where: eq(users.email, 'no-session@invite.test') })
    const left = await db.query.sessions.findMany({ where: eq(sessions.userId, u!.id) })
    expect(left).toHaveLength(0)
  })

  // No throwaway password is hashed (Argon2 is ~170 ms of CPU each); Better Auth's
  // reset-password creates the credential account when the invitee sets a real one.
  it('creates the new invitee with no password', async () => {
    await invite('no-password@invite.test')
    const db = getCurrentTestDb()
    const u = await db.query.users.findFirst({ where: eq(users.email, 'no-password@invite.test') })
    expect(await db.query.accounts.findMany({ where: eq(accounts.userId, u!.id) })).toHaveLength(0)
  })
})

describe('POST /api/v1/users — reports whether the invitation email went out', () => {
  // The real send path (Better Auth → sendAuthEmail) swallows its own errors and only
  // records the outcome in email_log, so these stand in for it by writing that row.
  function logSend(to: string, status: 'sent' | 'failed', opts: { provider?: string; error?: string } = {}) {
    return getCurrentTestDb().insert(emailLog).values({
      id: ulid(), siteId: SITE, toAddress: to, subject: "You've been invited", category: 'auth',
      provider: opts.provider ?? 'cloudflare', status, error: opts.error ?? null,
    })
  }
  type Delivery = { emailDelivery: { sent: boolean; reason?: string } }

  it('says the email was sent when the provider accepted it', async () => {
    mockRequestPasswordReset.mockImplementationOnce(({ body }: { body: { email: string } }) => logSend(body.email, 'sent'))
    const res = await invite('delivered@invite.test') as Delivery
    expect(res.emailDelivery).toEqual({ sent: true })
  })

  it('explains an unonboarded sending domain instead of reporting success', async () => {
    mockRequestPasswordReset.mockImplementationOnce(({ body }: { body: { email: string } }) =>
      logSend(body.email, 'failed', { error: 'destination address is not a verified address' }))
    const res = await invite('User+Plus@invite.test') as Delivery
    expect(res.emailDelivery.sent).toBe(false)
    expect(res.emailDelivery.reason).toMatch(/Email Sending/)
    // The user is still added — only the email is missing.
    const added = await getCurrentTestDb().query.users.findFirst({ where: eq(users.email, 'user+plus@invite.test') })
    expect(added).toBeTruthy()
  })

  it('flags the console provider, which only logs the email', async () => {
    mockRequestPasswordReset.mockImplementationOnce(({ body }: { body: { email: string } }) => logSend(body.email, 'sent', { provider: 'console' }))
    const res = await invite('console@invite.test') as Delivery
    expect(res.emailDelivery.sent).toBe(false)
    expect(res.emailDelivery.reason).toMatch(/No email provider/)
  })

  it('reports not sent when nothing was logged at all', async () => {
    const res = await invite('silent@invite.test') as Delivery
    expect(res.emailDelivery.sent).toBe(false)
  })

  it('ignores an older log row for the same address', async () => {
    await getCurrentTestDb().insert(emailLog).values({
      id: ulid(), siteId: SITE, toAddress: 'old@invite.test', subject: 'old', category: 'auth',
      provider: 'cloudflare', status: 'sent', createdAt: '2020-01-01 00:00:00',
    })
    const res = await invite('old@invite.test') as Delivery
    expect(res.emailDelivery.sent).toBe(false)
  })
})

describe('PATCH /api/v1/users/:id — unclaimed promotion & API key cleanup', () => {
  it('promotes an unclaimed member via pending invitation instead of granting staff role directly, and deletes API keys on demotion', async () => {
    const db = getCurrentTestDb()
    const { apiKeys } = await import('@nuxflow/db/schema')
    const { default: patchUser } = await import('../../server/api/v1/users/[id].patch')

    const memberId = await seedUser(db, { email: 'unclaimed-member@invite.test', emailVerified: false })
    await seedRole(db, memberId, SITE, 'member')

    const promoteEv = createMockEvent({
      siteId: SITE,
      session: { user: { id: adminId, name: 'Admin', email: 'admin@invite.test' } },
      params: { id: memberId },
      body: { role: 'editor' },
    }) as unknown as H3Event
    const res = await (patchUser as Handler)(promoteEv) as { pendingInvitation?: boolean; success?: boolean }
    expect(res.pendingInvitation).toBe(true)

    const roleRow = await db.query.userSiteRoles.findFirst({
      where: and(eq(userSiteRoles.userId, memberId), eq(userSiteRoles.siteId, SITE)),
    })
    expect(roleRow?.role).toBe('member')

    const inv = await db.query.siteInvitations.findFirst({
      where: and(eq(siteInvitations.userId, memberId), eq(siteInvitations.siteId, SITE)),
    })
    expect(inv?.role).toBe('editor')

    // Demoting a verified staff user to viewer deletes their site API keys.
    const staffId = await seedUser(db, { email: 'staff-with-key@invite.test', emailVerified: true })
    await seedRole(db, staffId, SITE, 'editor')
    await db.insert(apiKeys).values({
      id: ulid(),
      siteId: SITE,
      userId: staffId,
      name: 'Test Key',
      keyHash: 'hash-1',
      keyPrefix: 'nxf_1234',
      scopes: ['read:content'],
    })

    const demoteEv = createMockEvent({
      siteId: SITE,
      session: { user: { id: adminId, name: 'Admin', email: 'admin@invite.test' } },
      params: { id: staffId },
      body: { role: 'viewer' },
    }) as unknown as H3Event
    await (patchUser as Handler)(demoteEv)

    const remainingKeys = await db.query.apiKeys.findMany({
      where: and(eq(apiKeys.siteId, SITE), eq(apiKeys.userId, staffId)),
    })
    expect(remainingKeys).toHaveLength(0)
  })
})

describe('POST /api/v1/users — several addresses at once', () => {
  function inviteMany(emails: string[], role = 'author') {
    return (inviteHandler as Handler)(createMockEvent({
      siteId: SITE,
      session: { user: { id: adminId, name: 'Admin', email: 'admin@invite.test' } },
      body: { emails, role },
    }) as unknown as H3Event) as Promise<{ results: { email: string; outcome: string; message?: string }[] }>
  }

  it('invites each address and reports each one, without one bad address stopping the rest', async () => {
    const db = getCurrentTestDb()
    const memberId = await seedUser(db, { email: 'bulk-already@invite.test' })
    await seedRole(db, memberId, SITE, 'viewer')
    await seedPreRegistered('bulk-claimed@invite.test', { emailVerified: true })

    const { results } = await inviteMany(['bulk-new@invite.test', 'Bulk-New@invite.test', 'bulk-claimed@invite.test', 'bulk-already@invite.test', 'not-an-address'])

    expect(results).toEqual([
      expect.objectContaining({ email: 'bulk-new@invite.test', outcome: 'invited' }),
      expect.objectContaining({ email: 'bulk-claimed@invite.test', outcome: 'added' }),
      { email: 'bulk-already@invite.test', outcome: 'already' },
      expect.objectContaining({ email: 'not-an-address', outcome: 'failed' }),
    ])
    // A new address gets a name from its local part until they set their own.
    const created = await db.query.users.findFirst({ where: eq(users.email, 'bulk-new@invite.test') })
    expect(created?.name).toBe('bulk-new')
    expect((await db.query.siteInvitations.findFirst({ where: and(eq(siteInvitations.userId, created!.id), eq(siteInvitations.siteId, SITE)) }))?.role).toBe('author')
  })

  it('refuses more than 20 addresses', async () => {
    const emails = Array.from({ length: 21 }, (_, i) => `many-${i}@invite.test`)
    await expect(inviteMany(emails)).rejects.toMatchObject({ statusCode: 422 })
  })
})
