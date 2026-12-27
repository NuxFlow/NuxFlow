/**
 * Privacy policy generator (server/utils/gdpr-policy.ts) and the admin POST route
 * (/_nuxflow/privacy) that writes it to the site's /privacy page or runs a DSAR erase.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { auditLogs, contentItems, contentRevisions, mailingListSubscribers } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedContentType, seedSetting, seedSite, seedTier, seedUser } from '../helpers/seed'
import { generateSitePrivacyPolicy } from '../../server/utils/gdpr-policy'
import privacyPostHandler from '../../server/routes/_nuxflow/privacy.post'
import { getAnalyticsEngine } from '../../server/utils/cf-env'
import { PRIVACY_SETTINGS_KEY } from '../../shared/lib/privacy-settings'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

vi.mock('../../server/utils/permissions', () => ({
  requireRole: vi.fn(async () => ({ userId: ADMIN_ID, role: 'admin' })),
}))

vi.mock('../../server/utils/edge-cache', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  purgeAllPublicPages: vi.fn(async () => {}),
}))

vi.mock('../../server/utils/cf-env', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAnalyticsEngine: vi.fn(() => null),
}))

const MINIMAL = 'site-gdpr-policy-min'
const FULL = 'site-gdpr-policy-full'
const ROUTE = 'site-gdpr-policy-route'
const ROUTE_NO_PAGE_TYPE = 'site-gdpr-policy-notype'
const ADMIN_ID = 'user-gdpr-policy-admin'

type Handler = (e: H3Event) => Promise<unknown>
type TipTap = { type: string; text?: string; content?: TipTap[] }

function textOf(node: TipTap): string {
  return (node.text ?? '') + (node.content ?? []).map(textOf).join('\n')
}

function post(siteId: string, body: unknown, headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' }) {
  return createMockEvent({ siteId, method: 'POST', body, headers: { host: 'x.localhost', ...headers } }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedUser(db, { id: ADMIN_ID, email: 'admin@gdpr-policy.test', name: 'Admin' })

  await seedSite(db, { id: MINIMAL, domain: 'min.gdpr.localhost', name: 'Minimal Site' })

  await seedSite(db, { id: FULL, domain: 'full.gdpr.localhost', name: 'Full Site' })
  await seedSetting(db, FULL, PRIVACY_SETTINGS_KEY, {
    controllerName: 'Acme Ltd',
    controllerAddress: '1 High Street, London',
    dpoName: 'Dana',
    dpoEmail: 'privacy@acme.test',
    proxyGoogleFonts: false,
    formSubmissionRetentionDays: 90,
    pastBookingRetentionDays: 365,
    galleryPickRetentionDays: 60,
  })
  await seedSetting(db, FULL, 'chatbot.settings', { enabled: true })
  await seedSetting(db, FULL, 'mailing_list.signup', { popupEnabled: true, brevoListId: 12 })
  await seedSetting(db, FULL, 'shop.enabled', true)
  await seedSetting(db, FULL, 'email.provider', 'resend')
  await seedSetting(db, FULL, 'integrations.turnstile_site_key', '0x123')
  await seedSetting(db, FULL, 'appearance.analytics_head_html', '<script></script>')
  await seedSetting(db, FULL, 'privacy.cookie_banner', { codeWaitsForConsent: true })
  await seedTier(db, FULL, { isActive: true })

  await seedSite(db, { id: ROUTE, domain: 'route.gdpr.localhost', name: 'Route Site' })
  await seedContentType(db, ROUTE, { slug: 'page' })
  await seedSite(db, { id: ROUTE_NO_PAGE_TYPE, domain: 'notype.gdpr.localhost', name: 'No Type' })
})

afterAll(teardownTestDb)

describe('generateSitePrivacyPolicy', () => {
  it('falls back to the site name and a placeholder contact, and leaves optional sections out', async () => {
    const doc = await generateSitePrivacyPolicy(createMockEvent({ siteId: MINIMAL }) as unknown as H3Event, MINIMAL) as TipTap
    expect(doc.type).toBe('doc')
    const text = textOf(doc)
    expect(text).toContain('Minimal Site')
    expect(text).toContain('[your privacy contact email]')
    expect(text).toContain('Your Rights Under GDPR')
    expect(text).not.toContain('Stripe')
    expect(text).not.toContain('website assistant')
    expect(text).not.toContain('mailing list synchronisation')
    expect(text).not.toContain('Turnstile')
    // proxyGoogleFonts defaults to on
    expect(text).toContain('Web fonts: served directly through this website')
  })

  it('says how to object to visitor statistics, only while the site counts views', async () => {
    const generate = async () => textOf(await generateSitePrivacyPolicy(createMockEvent({ siteId: MINIMAL }) as unknown as H3Event, MINIMAL) as TipTap)
    expect(await generate()).not.toContain('Visitor statistics')
    vi.mocked(getAnalyticsEngine).mockReturnValueOnce({ writeDataPoint: () => {} } as never)
    const text = await generate()
    expect(text).toContain('Visitor statistics: we count page views')
    expect(text).toContain('You can object at any time')
  })

  it('says how to complain, to the site and to the regulator', async () => {
    const text = textOf(await generateSitePrivacyPolicy(createMockEvent({ siteId: FULL }) as unknown as H3Event, FULL) as TipTap)
    expect(text).toContain('please tell us at privacy@acme.test')
    expect(text).toContain('within 30 days')
    expect(text).toContain('Information Commissioner’s Office')
  })

  it('names the controller and lists every processor and retention window the site uses', async () => {
    const doc = await generateSitePrivacyPolicy(createMockEvent({ siteId: FULL }) as unknown as H3Event, FULL) as TipTap
    const text = textOf(doc)
    expect(text).toContain('Acme Ltd (1 High Street, London)')
    expect(text).toContain('Dana at privacy@acme.test')
    expect(text).toContain('Stripe')
    expect(text).toContain('Email delivery provider (resend)')
    expect(text).toContain('Brevo (mailing list synchronisation)')
    expect(text).toContain('AI inference provider')
    expect(text).toContain('Cloudflare Turnstile')
    expect(text).toContain('Order, billing, and delivery details')
    expect(text).toContain('Form submissions: retained for 90 days.')
    expect(text).toContain('Past bookings & RSVPs: retained for 365 days.')
    expect(text).toContain('Client gallery picks: retained for 60 days.')
    expect(text).toContain('chat transcripts: automatically deleted after 30 days')
    expect(text).toContain('held back until you explicitly consent')
    expect(text).not.toContain('Web fonts: served directly')
  })
})

describe('POST /_nuxflow/privacy', () => {
  it('refuses a cross-site request before checking anything else', async () => {
    await expect((privacyPostHandler as Handler)(post(ROUTE, { action: 'generate-policy' }, { 'sec-fetch-site': 'cross-site' })))
      .rejects.toMatchObject({ statusCode: 403 })
  })

  it('creates a published /privacy page and audits it', async () => {
    const res = await (privacyPostHandler as Handler)(post(ROUTE, { action: 'generate-policy' })) as { id: string; slug: string; updated: boolean }
    expect(res).toMatchObject({ slug: 'privacy', updated: false })

    const db = getCurrentTestDb()
    const item = await db.query.contentItems.findFirst({ where: eq(contentItems.id, res.id) })
    expect(item).toMatchObject({ siteId: ROUTE, slug: 'privacy', status: 'published', visibility: 'public', title: 'Privacy Policy' })
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, res.id))
    expect(logs.some(l => l.action === 'create')).toBe(true)
  })

  it('refuses to replace an existing /privacy page without overwrite (409)', async () => {
    await expect((privacyPostHandler as Handler)(post(ROUTE, { action: 'generate-policy' })))
      .rejects.toMatchObject({ statusCode: 409 })
  })

  it('overwrites the existing page, keeping the old text as a revision and bumping the version', async () => {
    const db = getCurrentTestDb()
    const before = (await db.query.contentItems.findFirst({ where: and(eq(contentItems.siteId, ROUTE), eq(contentItems.slug, 'privacy')) }))!
    await db.update(contentItems).set({ title: 'My own policy' }).where(eq(contentItems.id, before.id))

    const res = await (privacyPostHandler as Handler)(post(ROUTE, { action: 'generate-policy', mode: 'overwrite' })) as { id: string; updated: boolean }
    expect(res).toMatchObject({ id: before.id, updated: true })

    const after = (await db.query.contentItems.findFirst({ where: eq(contentItems.id, before.id) }))!
    expect(after.version).toBe(before.version + 1)
    const revisions = await db.select().from(contentRevisions).where(eq(contentRevisions.itemId, before.id))
    expect(revisions.some(r => r.title === 'My own policy' && r.kind === 'milestone')).toBe(true)
  })

  it('404s when the site has no page content type', async () => {
    await expect((privacyPostHandler as Handler)(post(ROUTE_NO_PAGE_TYPE, { action: 'generate-policy' })))
      .rejects.toMatchObject({ statusCode: 404 })
  })

  it('runs a DSAR erase for this site only', async () => {
    const db = getCurrentTestDb()
    await db.insert(mailingListSubscribers).values([
      { id: 'mls-route', siteId: ROUTE, email: 'subject@gdpr.test', status: 'subscribed', source: 'popup' },
      { id: 'mls-other', siteId: FULL, email: 'subject@gdpr.test', status: 'subscribed', source: 'popup' },
    ])
    await (privacyPostHandler as Handler)(post(ROUTE, { action: 'dsar-erase', email: 'subject@gdpr.test' }))

    const left = await db.select({ id: mailingListSubscribers.id }).from(mailingListSubscribers)
      .where(eq(mailingListSubscribers.email, 'subject@gdpr.test'))
    expect(left.map(r => r.id)).toEqual(['mls-other'])
  })
})
