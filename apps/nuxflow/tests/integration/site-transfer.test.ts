/**
 * Site ownership transfer (server/utils/site-transfer.ts) from Super Admin → Sites and from
 * the customer's own My hosting page.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { auditLogs, hostingSubscriptions, siteSettings, userSiteRoles } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedRole, seedSite, seedUser } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
const sendTemplatedEmail = vi.fn(async () => ({}))
vi.mock('../../server/utils/email-template', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendTemplatedEmail: (...args: unknown[]) => sendTemplatedEmail(...(args as [])),
}))

vi.mock('../../server/utils/accounts-origin', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isCentralAuth: () => true,
  isAccountsHost: (event: { _headers?: Record<string, string> }) => event._headers?.host === 'accounts.xfer.test',
  accountsUrl: (path: string) => `https://accounts.xfer.test${path}`,
}))

const { clearHostingPlatformCache, HOSTING_PLATFORM_SETTING_KEY } = await import('../../server/utils/hosting-platform')
const { default: adminTransfer } = await import('../../server/api/v1/admin/sites/[id]/transfer.post')
const { default: customerTransfer } = await import('../../server/api/accounts/hosting/sites/[id]/transfer.post')

type Handler = (e: H3Event) => Promise<unknown>

const PRIMARY = 'site-xfer-primary'
const HOSTED = 'site-xfer-hosted'
const PAUSED = 'site-xfer-paused'
let operatorId: string
let ownerId: string
let newOwnerId: string
let strangerId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: PRIMARY, domain: 'platform.xfer.test', name: 'Platform', isPrimary: true })
  await seedSite(db, { id: HOSTED, domain: 'shop.xfer.test', name: 'Cara Shop' })
  await seedSite(db, { id: PAUSED, domain: 'paused.xfer.test', name: 'Paused' })

  operatorId = await seedUser(db, { name: 'Op', email: 'op@xfer.test' })
  ownerId = await seedUser(db, { name: 'Cara', email: 'cara@xfer.test' })
  newOwnerId = await seedUser(db, { name: 'Nia', email: 'nia@xfer.test' })
  strangerId = await seedUser(db, { name: 'Sam', email: 'sam@xfer.test' })
  await seedUser(db, { name: 'Banned', email: 'banned@xfer.test', banned: true })
  // Pre-registered: never confirmed the address, no staff role anywhere.
  await seedUser(db, { name: 'Squatter', email: 'squat@xfer.test', emailVerified: false })
  // An older team account: never verified (predates verification) but staff somewhere.
  const veteranId = await seedUser(db, { name: 'Vet', email: 'vet@xfer.test', emailVerified: false })
  await seedRole(db, veteranId, PAUSED, 'editor')

  await seedRole(db, operatorId, PRIMARY, 'super_admin')
  await seedRole(db, ownerId, HOSTED, 'admin')
  await seedRole(db, ownerId, PAUSED, 'admin')
  await db.insert(siteSettings).values({ id: 'xfer-hosting-on', siteId: PRIMARY, key: HOSTING_PLATFORM_SETTING_KEY, value: true })
  clearHostingPlatformCache()

  const sub = { planId: 'plan-1', interval: 'month' as const, status: 'active', requestedSubdomain: 'x', requestedSiteName: 'x' }
  await db.insert(hostingSubscriptions).values([
    { id: 'hs-xfer-1', ownerUserId: ownerId, hostedSiteId: HOSTED, ...sub },
    { id: 'hs-xfer-2', ownerUserId: ownerId, hostedSiteId: PAUSED, pausedForNonPayment: true, ...sub },
  ])
})

afterAll(teardownTestDb)

const as = (userId: string, email: string) => ({ user: { id: userId, name: 'U', email } })

function adminEvent(siteId: string, body: unknown): H3Event {
  return createMockEvent({
    siteId: PRIMARY,
    method: 'POST',
    session: as(operatorId, 'op@xfer.test'),
    params: { id: siteId },
    body,
    headers: { host: 'platform.xfer.test' },
  }) as unknown as H3Event
}

function customerEvent(userId: string, email: string, siteId: string, body: unknown, host = 'accounts.xfer.test'): H3Event {
  return createMockEvent({
    siteId: undefined,
    method: 'POST',
    session: as(userId, email),
    params: { id: siteId },
    body,
    headers: { host },
  }) as unknown as H3Event
}

async function roleOf(userId: string, siteId: string) {
  const [row] = await getCurrentTestDb().select({ role: userSiteRoles.role }).from(userSiteRoles)
    .where(and(eq(userSiteRoles.userId, userId), eq(userSiteRoles.siteId, siteId)))
  return row?.role ?? null
}

describe('POST /api/v1/admin/sites/:id/transfer (Super Admin)', () => {
  it('404s for an email with no account, and refuses a banned account', async () => {
    await expect((adminTransfer as Handler)(adminEvent(HOSTED, { newOwnerEmail: 'nobody@xfer.test' })))
      .rejects.toMatchObject({ statusCode: 404 })
    await expect((adminTransfer as Handler)(adminEvent(HOSTED, { newOwnerEmail: 'banned@xfer.test' })))
      .rejects.toMatchObject({ statusCode: 400 })
    expect(await roleOf(ownerId, HOSTED)).toBe('admin')
  })

  it("refuses an account that never confirmed its address and holds no staff role (could be pre-registered by anyone)", async () => {
    await expect((adminTransfer as Handler)(adminEvent(HOSTED, { newOwnerEmail: 'squat@xfer.test' })))
      .rejects.toMatchObject({ statusCode: 409, data: { code: 'owner_email_unverified' } })
    const sub = await getCurrentTestDb().query.hostingSubscriptions.findFirst({ where: eq(hostingSubscriptions.id, 'hs-xfer-1') })
    expect(sub?.ownerUserId).toBe(ownerId)
  })

  it('moves the hosting subscription, makes the new owner admin, keeps the old one unless asked, audits and emails', async () => {
    sendTemplatedEmail.mockClear()
    const res = await (adminTransfer as Handler)(adminEvent(HOSTED, { newOwnerEmail: ' NIA@xfer.test ' })) as Record<string, unknown>
    expect(res).toMatchObject({ ok: true, siteId: HOSTED, newOwnerId, previousOwnerId: ownerId })

    const db = getCurrentTestDb()
    const sub = await db.query.hostingSubscriptions.findFirst({ where: eq(hostingSubscriptions.id, 'hs-xfer-1') })
    expect(sub?.ownerUserId).toBe(newOwnerId)
    expect(await roleOf(newOwnerId, HOSTED)).toBe('admin')
    expect(await roleOf(ownerId, HOSTED)).toBe('admin')

    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, HOSTED), eq(auditLogs.siteId, PRIMARY)))
    expect(logs.some(l => l.userId === operatorId && l.action === 'update')).toBe(true)
    expect(sendTemplatedEmail).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ to: 'nia@xfer.test' }))
  })

  it('removes the previous owner when asked', async () => {
    await (adminTransfer as Handler)(adminEvent(HOSTED, { newOwnerEmail: 'sam@xfer.test', removePreviousOwner: true }))
    expect(await roleOf(strangerId, HOSTED)).toBe('admin')
    expect(await roleOf(newOwnerId, HOSTED)).toBeNull()
  })
})

describe('POST /api/accounts/hosting/sites/:id/transfer (customer)', () => {
  it("only exists on the accounts origin while hosting is switched on (404 otherwise)", async () => {
    await expect((customerTransfer as Handler)(customerEvent(strangerId, 'sam@xfer.test', HOSTED, { newOwnerEmail: 'nia@xfer.test' }, 'shop.xfer.test')))
      .rejects.toMatchObject({ statusCode: 404 })

    const db = getCurrentTestDb()
    await db.update(siteSettings).set({ value: false }).where(eq(siteSettings.id, 'xfer-hosting-on'))
    clearHostingPlatformCache()
    try {
      await expect((customerTransfer as Handler)(customerEvent(strangerId, 'sam@xfer.test', HOSTED, { newOwnerEmail: 'nia@xfer.test' })))
        .rejects.toMatchObject({ statusCode: 404 })
    }
    finally {
      await db.update(siteSettings).set({ value: true }).where(eq(siteSettings.id, 'xfer-hosting-on'))
      clearHostingPlatformCache()
    }
    const sub = await db.query.hostingSubscriptions.findFirst({ where: eq(hostingSubscriptions.id, 'hs-xfer-1') })
    expect(sub?.ownerUserId).toBe(strangerId)
  })

  it('refuses a pre-registered, unknown or suspended address with one answer, so it never says which accounts exist', async () => {
    const answers = await Promise.all(['squat@xfer.test', 'nobody@xfer.test', 'banned@xfer.test'].map(email =>
      (customerTransfer as Handler)(customerEvent(strangerId, 'sam@xfer.test', HOSTED, { newOwnerEmail: email })).catch((e: { statusCode: number; message: string; data?: { code?: string } }) => e)))
    for (const a of answers) expect(a).toMatchObject({ statusCode: 409, data: { code: 'owner_not_ready' } })
    expect(new Set(answers.map(a => (a as { message: string }).message)).size).toBe(1)
  })

  it("404s for someone who doesn't own the site's subscription", async () => {
    // hs-xfer-1 now belongs to Sam (previous test); Cara no longer owns it.
    await expect((customerTransfer as Handler)(customerEvent(ownerId, 'cara@xfer.test', HOSTED, { newOwnerEmail: 'nia@xfer.test' })))
      .rejects.toMatchObject({ statusCode: 404 })
  })

  it('refuses while billing is paused for non-payment', async () => {
    await expect((customerTransfer as Handler)(customerEvent(ownerId, 'cara@xfer.test', PAUSED, { newOwnerEmail: 'nia@xfer.test' })))
      .rejects.toMatchObject({ statusCode: 403 })
  })

  it('lets the owner hand the site on', async () => {
    const res = await (customerTransfer as Handler)(customerEvent(strangerId, 'sam@xfer.test', HOSTED, { newOwnerEmail: 'cara@xfer.test' })) as Record<string, unknown>
    expect(res).toMatchObject({ ok: true, newOwnerId: ownerId, previousOwnerId: strangerId })
    const sub = await getCurrentTestDb().query.hostingSubscriptions.findFirst({ where: eq(hostingSubscriptions.id, 'hs-xfer-1') })
    expect(sub?.ownerUserId).toBe(ownerId)
  })

  it('accepts an older unverified account that already holds a staff role somewhere', async () => {
    const res = await (customerTransfer as Handler)(customerEvent(ownerId, 'cara@xfer.test', HOSTED, { newOwnerEmail: 'vet@xfer.test' })) as Record<string, unknown>
    expect(res).toMatchObject({ ok: true, previousOwnerId: ownerId })
  })

  it('rejects a malformed email', async () => {
    await expect((customerTransfer as Handler)(customerEvent(ownerId, 'cara@xfer.test', HOSTED, { newOwnerEmail: 'not-an-email' })))
      .rejects.toMatchObject({ statusCode: 422 })
  })
})
