/**
 * The signed-in person's own profile (GET/PATCH /api/v1/account), the Users list's session
 * lookup, and the Google/GitHub sign-up rules (server/utils/social-sign-up.ts).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedSetting } from '../helpers/seed'
import { sessions, userSiteRoles } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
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
}))

const { default: getProfile } = await import('../../server/api/v1/account/index.get')
const { default: patchProfile } = await import('../../server/api/v1/account/index.patch')
const { default: listUsers } = await import('../../server/api/v1/users/index.get')
const { isSocialSignUpPath, socialSignUpSite, addSocialSignUpMember } = await import('../../server/utils/social-sign-up')

const SITE = 'site-profile-01'
let userId: string
let adminId: string

type Handler = (e: H3Event) => Promise<unknown>

function ev(uid: string, body?: unknown) {
  return createMockEvent({ siteId: SITE, session: { user: { id: uid, name: 'U', email: `${uid}@p.test` } }, body }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'profile.localhost' })
  userId = await seedUser(db, { email: 'writer@p.test', name: 'Writer' })
  adminId = await seedUser(db, { email: 'admin@p.test', name: 'Admin' })
  await seedRole(db, userId, SITE, 'author')
  await seedRole(db, adminId, SITE, 'admin')
})

afterAll(teardownTestDb)

describe('your own profile', () => {
  it('saves name, bio, website and photo, and reads them back', async () => {
    await (patchProfile as Handler)(ev(userId, { name: 'Wren Writer', bio: 'Writes about birds.', website: 'https://wren.example', image: '/_nuxflow/media/site-profile-01/a.jpg' }))
    const { profile } = await (getProfile as Handler)(ev(userId)) as { profile: Record<string, unknown> }
    expect(profile).toMatchObject({ name: 'Wren Writer', bio: 'Writes about birds.', website: 'https://wren.example', image: '/_nuxflow/media/site-profile-01/a.jpg' })
  })

  it('clears a field sent empty, and refuses a non-https website or an empty name', async () => {
    await (patchProfile as Handler)(ev(userId, { bio: '' }))
    expect(((await (getProfile as Handler)(ev(userId))) as { profile: { bio: string | null } }).profile.bio).toBeNull()
    await expect((patchProfile as Handler)(ev(userId, { website: 'javascript:alert(1)' }))).rejects.toMatchObject({ statusCode: 422 })
    await expect((patchProfile as Handler)(ev(userId, { name: '  ' }))).rejects.toMatchObject({ statusCode: 422 })
  })
})

describe('Users list', () => {
  it('works for a site with more people than D1 allows bound parameters (one subquery, not an id list)', async () => {
    const db = getCurrentTestDb()
    const ids: string[] = []
    for (let i = 0; i < 120; i++) {
      const id = await seedUser(db, { email: `m${i}@p.test` })
      ids.push(id)
      await seedRole(db, id, SITE, 'member')
    }
    await db.insert(sessions).values({ id: ulid(), token: ulid(), userId: ids[5]!, expiresAt: new Date(Date.now() + 86_400_000).toISOString() })
    const { users } = await (listUsers as Handler)(ev(adminId)) as { users: { id: string; pending: boolean; addedAt: string }[] }
    expect(users.length).toBeGreaterThanOrEqual(122)
    expect(users.find(u => u.id === ids[5])?.pending).toBe(false)
    expect(users.every(u => typeof u.addedAt === 'string')).toBe(true)
  })
})

describe('Google/GitHub sign-up', () => {
  const hostEvent = () => createMockEvent({ headers: { host: 'profile.localhost' } }) as unknown as H3Event

  it('only applies to the OAuth endpoints, never to invites (sign-up/email)', () => {
    expect(isSocialSignUpPath('/callback/google')).toBe(true)
    expect(isSocialSignUpPath('/sign-in/social')).toBe(true)
    expect(isSocialSignUpPath('/sign-up/email')).toBe(false)
    expect(isSocialSignUpPath(undefined)).toBe(false)
  })

  it('is refused while the site has public registration off', async () => {
    await expect(socialSignUpSite(hostEvent())).rejects.toThrow(/Registration is closed/)
  })

  it('joins the site as a member when registration is on', async () => {
    const db = getCurrentTestDb()
    await seedSetting(db, SITE, 'auth.allow_public_registration', true)
    const siteId = await socialSignUpSite(hostEvent())
    expect(siteId).toBe(SITE)
    const newcomer = await seedUser(db, { email: 'oauth@p.test' })
    await addSocialSignUpMember(hostEvent(), SITE, newcomer)
    const row = await db.query.userSiteRoles.findFirst({ where: and(eq(userSiteRoles.userId, newcomer), eq(userSiteRoles.siteId, SITE)) })
    expect(row?.role).toBe('member')
  })
})
