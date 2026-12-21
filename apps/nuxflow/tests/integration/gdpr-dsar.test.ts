import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser } from '../helpers/seed'
import {
  appointments, auditLogs, chatConversations, classPassHoldings, comments,
  consentLogs, contentItems, contentTypes, eventRsvps, formSubmissions, forms,
  galleryPicks, hostingSubscriptions, mailingListSubscribers, orders, siteSettings,
  userSiteRoles,
} from '@nuxflow/db/schema'
import { eq } from 'drizzle-orm'
import { lookupSubjectByEmail, eraseSubjectByEmail } from '../../server/utils/gdpr-dsar'
import { checkFormAnswers } from '../../server/utils/form-submission'
import { eraseAppointmentByTeam } from '../../server/utils/appointments/team'
import { activeHostingSubscriptionSites, cleanupUserExternalAndEmailData, collectUserData, eraseUser } from '../../server/utils/account-data'
import { pruneOldData } from '../../server/scheduled/prune-old-data'
import privacyGetHandler from '../../server/routes/_nuxflow/privacy.get'
import { PRIVACY_SETTINGS_KEY } from '../../shared/lib/privacy-settings'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

vi.mock('../../server/utils/form-files', () => ({
  deleteSubmissionFiles: vi.fn(async () => {}),
}))

vi.mock('../../server/utils/inbox', () => ({
  deleteEmailObjectsBatch: vi.fn(async () => {}),
}))

vi.mock('../../server/utils/permissions', () => ({
  requireRole: vi.fn(async () => ({ userId: 'user-gdpr-admin-1', role: 'admin' })),
}))

const SITE_A = 'site-gdpr-dsar-a'
const SITE_B = 'site-gdpr-dsar-b'
const ADMIN_ID = 'user-gdpr-admin-1'
const SUBJECT_EMAIL = 'jane.doe@example.com'

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE_A, domain: 'gdpr-a.localhost' })
  await seedSite(db, { id: SITE_B, domain: 'gdpr-b.localhost' })
  await seedUser(db, { id: ADMIN_ID, email: 'admin@gdpr-a.localhost', name: 'Admin' })

  await db.insert(contentTypes).values({ id: 'ct-gdpr-a', siteId: SITE_A, slug: 'post', name: 'Posts', singularName: 'Post' })
  await db.insert(contentItems).values({ id: 'item-gdpr-a', siteId: SITE_A, typeId: 'ct-gdpr-a', slug: 'hello', title: 'Hello' })
  await db.insert(forms).values({ id: 'form-gdpr-a', siteId: SITE_A, name: 'Contact', slug: 'contact', fields: [] })

  // Site A records for SUBJECT_EMAIL
  await db.insert(comments).values({
    id: 'cmt-a1', siteId: SITE_A, itemId: 'item-gdpr-a', guestName: 'Jane', guestEmail: SUBJECT_EMAIL, body: 'Hello world', status: 'approved',
  })
  await db.insert(formSubmissions).values({
    id: 'sub-a1', formId: 'form-gdpr-a', siteId: SITE_A, data: { email: SUBJECT_EMAIL, message: 'Hi' },
  })
  await db.insert(mailingListSubscribers).values({
    id: 'subsc-a1', siteId: SITE_A, email: SUBJECT_EMAIL, status: 'subscribed', source: 'popup',
  })
  await db.insert(appointments).values([
    {
      id: 'appt-free', siteId: SITE_A, contentItemId: 'item-gdpr-a', blockId: 'b1',
      serviceName: 'Consult', startsAt: '2026-06-01T10:00:00Z', endsAt: '2026-06-01T11:00:00Z',
      blockedUntil: '2026-06-01T11:00:00Z', email: SUBJECT_EMAIL, name: 'Jane', status: 'confirmed',
    },
    {
      id: 'appt-paid', siteId: SITE_A, contentItemId: 'item-gdpr-a', blockId: 'b1',
      serviceName: 'Paid Consult', startsAt: '2026-06-02T10:00:00Z', endsAt: '2026-06-02T11:00:00Z',
      blockedUntil: '2026-06-02T11:00:00Z', email: SUBJECT_EMAIL, name: 'Jane', status: 'confirmed', paymentStatus: 'paid',
    },
  ])
  await db.insert(eventRsvps).values({
    id: 'rsvp-a1', siteId: SITE_A, contentItemId: 'item-gdpr-a', email: SUBJECT_EMAIL, name: 'Jane', status: 'confirmed',
  })
  await db.insert(classPassHoldings).values({
    id: 'pass-a1', siteId: SITE_A, passName: 'Free Pass', email: SUBJECT_EMAIL, creditsTotal: 5, creditsUsed: 0, status: 'active', amountPaid: 0,
  })
  await db.insert(orders).values({
    id: 'ord-a1', siteId: SITE_A, number: 1001, status: 'paid', email: SUBJECT_EMAIL, name: 'Jane Doe', currency: 'GBP', totalMinor: 2500,
  })
  await db.insert(chatConversations).values({
    id: 'chat-a1', siteId: SITE_A, visitorTokenHash: 'tok1', leadName: 'Jane', leadEmail: SUBJECT_EMAIL,
  })

  // Site B record for the SAME email — must NEVER be touched by Site A DSAR!
  await db.insert(mailingListSubscribers).values({
    id: 'subsc-b1', siteId: SITE_B, email: SUBJECT_EMAIL, status: 'subscribed', source: 'popup',
  })
})

afterAll(teardownTestDb)

describe('GDPR DSAR lookup & erasure', () => {
  it('finds all site-scoped records for an email without leaking other sites', async () => {
    const db = getCurrentTestDb()
    const res = await lookupSubjectByEmail(db, SITE_A, '  JANE.DOE@example.com ')
    expect(res.email).toBe(SUBJECT_EMAIL)
    expect(res.counts.comments).toBe(1)
    expect(res.counts.formSubmissions).toBe(1)
    expect(res.counts.mailingList).toBe(1)
    expect(res.counts.appointments).toBe(2)
    expect(res.counts.eventRsvps).toBe(1)
    expect(res.counts.classPasses).toBe(1)
    expect(res.counts.orders).toBe(1)
    expect(res.counts.chatConversations).toBe(1)
    expect(res.warnings.activePaidAppointments).toBe(1)
  })

  it('erases eligible records, preserves active paid bookings & orders when not anonymized, and isolates Site B', async () => {
    const db = getCurrentTestDb()
    const event = createMockEvent({ siteId: SITE_A }) as unknown as H3Event
    const res = await eraseSubjectByEmail(event, SITE_A, SUBJECT_EMAIL, { anonymizeOrders: false, actorUserId: ADMIN_ID })

    expect(res.deleted.commentsRedacted).toBe(1)
    expect(res.deleted.formSubmissions).toBe(1)
    expect(res.deleted.mailingList).toBe(1)
    expect(res.deleted.appointments).toBe(1)
    expect(res.skipped.paidAppointments).toBe(1)
    expect(res.skipped.retainedOrders).toBe(1)

    // Comment is redacted, not deleted
    const [cmt] = await db.select().from(comments).where(eq(comments.id, 'cmt-a1'))
    expect(cmt!.body).toBe('[deleted]')
    expect(cmt!.guestEmail).toBeNull()

    // Site B subscriber is completely untouched
    const siteBSub = await db.select().from(mailingListSubscribers).where(eq(mailingListSubscribers.id, 'subsc-b1'))
    expect(siteBSub).toHaveLength(1)

    // Audit log does not store plaintext subject email
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.siteId, SITE_A))
    const eraseLog = logs.find(l => l.action === 'gdpr_erase')
    expect(eraseLog).toBeTruthy()
    expect(JSON.stringify(eraseLog)).not.toContain(SUBJECT_EMAIL)
  })
})

describe('Form consent field validation', () => {
  it('requires true when consent field is required', () => {
    const fields = [{ id: 'c1', type: 'consent' as const, label: 'Privacy', name: 'privacy_ok', required: true }]
    expect(() => checkFormAnswers(fields, { privacy_ok: false })).toThrow()
    expect(checkFormAnswers(fields, { privacy_ok: true })).toEqual({ privacy_ok: true })
  })
})

describe('Appointment erasure, consent logs, account data, and retention pruning', () => {
  it('eraseAppointmentByTeam deletes unpaid/cancelled appointments and refuses active paid ones', async () => {
    const event = createMockEvent({ siteId: SITE_A }) as unknown as H3Event
    await expect(eraseAppointmentByTeam(event, 'appt-paid')).rejects.toMatchObject({ statusCode: 409 })

    const db = getCurrentTestDb()
    await db.insert(appointments).values({
      id: 'appt-erase-ok', siteId: SITE_A, contentItemId: 'item-gdpr-a', blockId: 'b1',
      serviceName: 'Free', startsAt: '2026-06-03T10:00:00Z', endsAt: '2026-06-03T11:00:00Z',
      blockedUntil: '2026-06-03T11:00:00Z', email: 'free@example.com', name: 'Free User', status: 'confirmed',
    })
    await eraseAppointmentByTeam(event, 'appt-erase-ok')
    const remaining = await db.select().from(appointments).where(eq(appointments.id, 'appt-erase-ok'))
    expect(remaining).toHaveLength(0)
  })

  it('GET /_nuxflow/privacy?action=consent-logs returns paginated summary and CSV export', async () => {
    const db = getCurrentTestDb()
    await db.insert(consentLogs).values([
      { id: 'cl-1', siteId: SITE_A, analytics: true, marketing: true, consentId: 'cid-1', policyVersion: 'v1:11111111' },
      { id: 'cl-2', siteId: SITE_A, analytics: true, marketing: false, consentId: 'cid-2', policyVersion: 'v1:11111111' },
    ])

    const jsonRes = await (privacyGetHandler as (e: H3Event) => Promise<{ total: number; summary: { acceptedAll: number; analyticsOnly: number } }>)(
      createMockEvent({ siteId: SITE_A, query: { action: 'consent-logs', page: '1', limit: '25' } }) as unknown as H3Event,
    )
    expect(jsonRes.total).toBe(2)
    expect(jsonRes.summary.acceptedAll).toBe(1)
    expect(jsonRes.summary.analyticsOnly).toBe(1)

    const csvRes = await (privacyGetHandler as (e: H3Event) => Promise<string>)(
      createMockEvent({ siteId: SITE_A, query: { action: 'consent-logs', format: 'csv' } }) as unknown as H3Event,
    )
    expect(csvRes).toContain('id,created_at,analytics,marketing,policy_version,consent_id')
    expect(csvRes).toContain('"cid-1"')
  })

  it('collectUserData exports expanded tables and eraseUser scrubs form metadata + detaches orders', async () => {
    const db = getCurrentTestDb()
    const userId = 'user-gdpr-member-1'
    const userEmail = 'member.export@example.com'
    await seedUser(db, { id: userId, email: userEmail, name: 'Member Export' })
    await db.insert(userSiteRoles).values({ id: 'usr-m1', userId, siteId: SITE_A, role: 'member' })
    await db.insert(formSubmissions).values({
      id: 'sub-member-1', formId: 'form-gdpr-a', siteId: SITE_A, userId,
      data: { note: 'secret' }, ipAddress: '1.2.3.4', userAgent: 'Mozilla/5.0', storedBytes: 1024,
    })
    await db.insert(orders).values({
      id: 'ord-member-1', siteId: SITE_A, number: 1002, status: 'paid', email: userEmail, name: 'Member', userId, currency: 'GBP', totalMinor: 1000,
    })
    await db.insert(mailingListSubscribers).values({
      id: 'mls-member-1', siteId: SITE_A, email: userEmail, status: 'subscribed', source: 'block',
    })
    await db.insert(hostingSubscriptions).values({
      id: 'hs-member-1', ownerUserId: userId, planId: 'plan-1', interval: 'month', status: 'active',
      requestedSubdomain: 'mysite', requestedSiteName: 'My Hosted Site',
    })

    const exported = await collectUserData(db, userId, userEmail)
    expect(exported.orders).toHaveLength(1)
    expect(exported.mailingListSubscriptions).toHaveLength(1)
    expect(exported.hostingSubscriptions).toHaveLength(1)

    const activeHosting = await activeHostingSubscriptionSites(db, userId)
    expect(activeHosting).toEqual(['My Hosted Site'])

    const event = createMockEvent({ siteId: SITE_A }) as unknown as H3Event
    await cleanupUserExternalAndEmailData(event, db, userId, userEmail)
    expect(await db.select().from(mailingListSubscribers).where(eq(mailingListSubscribers.email, userEmail))).toHaveLength(0)

    await db.delete(hostingSubscriptions).where(eq(hostingSubscriptions.id, 'hs-member-1'))
    await eraseUser(db, userId, null, userEmail)

    const [redactedSub] = await db.select().from(formSubmissions).where(eq(formSubmissions.id, 'sub-member-1'))
    expect(redactedSub!.userId).toBeNull()
    expect(redactedSub!.ipAddress).toBeNull()
    expect(redactedSub!.userAgent).toBeNull()
    expect(redactedSub!.storedBytes).toBe(0)
    expect(redactedSub!.data).toMatchObject({ redacted: true })

    const [detachedOrder] = await db.select().from(orders).where(eq(orders.id, 'ord-member-1'))
    expect(detachedOrder!.userId).toBeNull()
  })

  it('pruneOldData removes 30+ day spam forms/comments and honours per-site retention settings', async () => {
    const db = getCurrentTestDb()
    const oldDate = new Date(Date.now() - 45 * 86_400_000).toISOString().replace('T', ' ').slice(0, 19)
    const oldIso = new Date(Date.now() - 45 * 86_400_000).toISOString()

    await db.insert(formSubmissions).values([
      { id: 'sub-spam-old', formId: 'form-gdpr-a', siteId: SITE_A, data: { msg: 'spam' }, status: 'spam', createdAt: oldDate },
      { id: 'sub-norm-old', formId: 'form-gdpr-a', siteId: SITE_A, data: { msg: 'legit' }, status: 'read', createdAt: oldDate },
    ])
    await db.insert(comments).values({
      id: 'cmt-spam-old', siteId: SITE_A, itemId: 'item-gdpr-a', body: 'buy now', status: 'spam', createdAt: oldDate,
    })
    await db.insert(galleryPicks).values({
      id: 'gp-old', siteId: SITE_A, contentItemId: 'item-gdpr-a', blockId: 'g1', pickerTokenHash: 'hash1', pickerName: 'Client', updatedAt: oldIso,
    })
    await db.insert(siteSettings).values({
      id: 'ss-priv-a',
      siteId: SITE_A,
      key: PRIVACY_SETTINGS_KEY,
      value: { formSubmissionRetentionDays: 30, pastBookingRetentionDays: 30, galleryPickRetentionDays: 30 },
    })

    const res = await pruneOldData()
    expect(res.prunedSpamFormSubmissions).toBeGreaterThanOrEqual(1)
    expect(res.prunedSpamComments).toBeGreaterThanOrEqual(1)
    expect(res.prunedRetainedFormSubmissions).toBeGreaterThanOrEqual(1)
    expect(res.prunedRetainedGalleryPicks).toBeGreaterThanOrEqual(1)
    expect(await db.select().from(formSubmissions).where(eq(formSubmissions.id, 'sub-norm-old'))).toHaveLength(0)
    expect(await db.select().from(galleryPicks).where(eq(galleryPicks.id, 'gp-old'))).toHaveLength(0)
  })
})
