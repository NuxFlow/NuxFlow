/**
 * The "decline this invitation" link (POST /_nuxflow/invitation) and the cleaning of
 * invitation details that arrive from a pool (cleanInviteEmailDetails).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { auditLogs, notifications, siteInvitations, verifications } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
vi.mock('../../server/utils/rate-limit', () => ({ rateLimit: vi.fn().mockResolvedValue(undefined) }))

const { default: invitationRoute } = await import('../../server/routes/_nuxflow/invitation.post')
const { pendingInvitationInsert } = await import('../../server/utils/invitations')
const { invitationLinkToken, cleanInviteEmailDetails, invitationEmailContent, lengthenInviteLink } = await import('../../server/utils/invite-email')

type Handler = (e: H3Event) => Promise<unknown>
const SITE = 'site-inv-decline-01'
const OTHER = 'site-inv-decline-02'
let adminId: string

const db = () => getCurrentTestDb()

function post(body: Record<string, unknown>, siteId = SITE, headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' }) {
  return (invitationRoute as Handler)(createMockEvent({ siteId, method: 'POST', body, headers }) as unknown as H3Event)
}

async function invited(email: string) {
  const userId = await seedUser(db(), { email, emailVerified: false })
  await pendingInvitationInsert(db(), { siteId: SITE, userId, role: 'editor', invitedBy: adminId })
  const inv = await db().query.siteInvitations.findFirst({ where: and(eq(siteInvitations.userId, userId), eq(siteInvitations.siteId, SITE)) })
  return { userId, id: inv!.id, token: await invitationLinkToken(SITE, inv!.id) }
}

beforeAll(async () => {
  await initTestDb()
  await seedSite(db(), { id: SITE, domain: 'inv-decline.localhost', name: 'Decline Site' })
  await seedSite(db(), { id: OTHER, domain: 'inv-decline2.localhost' })
  adminId = await seedUser(db(), { email: 'admin@inv-decline.test', name: 'Admin' })
  await seedRole(db(), adminId, SITE, 'admin')
})
afterAll(teardownTestDb)

describe('POST /_nuxflow/invitation', () => {
  it('describes an open invitation without changing it', async () => {
    const inv = await invited('check@inv-decline.test')
    expect(await post({ action: 'check', id: inv.id, token: inv.token })).toEqual({ status: 'open', siteName: 'Decline Site', role: 'editor' })
    expect(await db().query.siteInvitations.findFirst({ where: eq(siteInvitations.id, inv.id) })).toBeDefined()
  })

  it('declines: removes the invitation, records it, and tells the inviter', async () => {
    const inv = await invited('decline@inv-decline.test')
    expect(await post({ action: 'decline', id: inv.id, token: inv.token })).toMatchObject({ status: 'declined' })
    expect(await db().query.siteInvitations.findFirst({ where: eq(siteInvitations.id, inv.id) })).toBeUndefined()
    const audit = await db().query.auditLogs.findFirst({ where: and(eq(auditLogs.siteId, SITE), eq(auditLogs.action, 'decline')) })
    expect(audit?.resourceId).toBe(inv.userId)
    const note = await db().query.notifications.findFirst({ where: and(eq(notifications.userId, adminId), eq(notifications.type, 'team.invitation')) })
    expect(note?.title).toContain('declined')
    // Pressing it again is harmless.
    expect(await post({ action: 'decline', id: inv.id, token: inv.token })).toMatchObject({ status: 'gone' })
  })

  it('refuses a wrong token, and a token for another site', async () => {
    const inv = await invited('forged@inv-decline.test')
    await expect(post({ action: 'decline', id: inv.id, token: 'a'.repeat(64) })).rejects.toMatchObject({ statusCode: 403 })
    await expect(post({ action: 'decline', id: inv.id, token: inv.token }, OTHER)).rejects.toMatchObject({ statusCode: 403 })
    expect(await db().query.siteInvitations.findFirst({ where: eq(siteInvitations.id, inv.id) })).toBeDefined()
  })

  it('refuses a request from another site', async () => {
    const inv = await invited('cross@inv-decline.test')
    await expect(post({ action: 'decline', id: inv.id, token: inv.token }, SITE, { 'sec-fetch-site': 'cross-site' })).rejects.toMatchObject({ statusCode: 403 })
  })

  it('says an expired invitation is closed', async () => {
    const inv = await invited('expired@inv-decline.test')
    await db().update(siteInvitations).set({ expiresAt: '2000-01-01T00:00:00.000Z' }).where(eq(siteInvitations.id, inv.id))
    expect(await post({ action: 'check', id: inv.id, token: inv.token })).toMatchObject({ status: 'gone' })
  })
})

describe('cleanInviteEmailDetails', () => {
  it('keeps only known roles, short text and an /invitation link', () => {
    expect(cleanInviteEmailDetails({ name: ' Ann ', inviterName: 'Bo', role: 'editor', declineUrl: 'https://a.example/invitation?id=1&token=2' }))
      .toEqual({ name: 'Ann', inviterName: 'Bo', role: 'editor', declineUrl: 'https://a.example/invitation?id=1&token=2' })
    expect(cleanInviteEmailDetails({ role: 'super_admin', declineUrl: 'javascript:alert(1)//invitation', name: 'x'.repeat(500) }))
      .toEqual({ name: 'x'.repeat(100), inviterName: undefined, role: undefined, declineUrl: undefined })
    expect(cleanInviteEmailDetails({ declineUrl: 'https://evil.example/elsewhere' }).declineUrl).toBeUndefined()
    expect(cleanInviteEmailDetails(null)).toEqual({})
  })
})

describe('the invitation email', () => {
  it("lengthens the set-password link to the invitation's 14 days", async () => {
    await db().insert(verifications).values({ id: 'v1', identifier: 'reset-password:tok123', value: 'u1', expiresAt: new Date(Date.now() + 3_600_000).toISOString() })
    await lengthenInviteLink(db(), 'tok123')
    const row = await db().query.verifications.findFirst({ where: eq(verifications.id, 'v1') })
    expect(new Date(row!.expiresAt).getTime() - Date.now()).toBeGreaterThan(13 * 86_400_000)
  })

  it('says who invited them, as what, with the typed name and a decline link', () => {
    const { subject, template } = invitationEmailContent({
      siteName: 'Acme',
      accountName: 'Squatter',
      url: 'https://accounts.example/reset',
      invite: { name: 'Jane', inviterName: 'Sam', role: 'editor', declineUrl: 'https://acme.example/invitation?id=1&token=2' },
    })
    expect(subject).toBe('Sam invited you to Acme')
    expect(template.paragraphs[0]).toBe('Hi Jane,')
    expect(template.paragraphs[1]).toBe('Sam has invited you to join Acme as an Editor.')
    expect(template.paragraphs[2]).toContain('14 days')
    expect(template.secondaryLink?.url).toBe('https://acme.example/invitation?id=1&token=2')
  })

  it("keeps the one-hour wording when this app didn't send it", () => {
    const { template } = invitationEmailContent({ siteName: 'Acme', accountName: 'Pat', url: 'https://x', invite: undefined })
    expect(template.paragraphs[0]).toBe('Hi Pat,')
    expect(template.paragraphs[2]).toContain('1 hour')
    expect(template).not.toHaveProperty('secondaryLink')
  })
})
