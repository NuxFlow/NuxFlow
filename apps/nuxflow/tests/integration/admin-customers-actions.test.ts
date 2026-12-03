/**
 * Super Admin → Customers actions: ban/unban an account, re-send a site owner's welcome
 * email, and schedule a renewal-time price change for a group of hosting subscribers.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { auditLogs, hostingPlans, hostingSubscriptions, sessions, siteSettings, sites, users } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedRole, seedSite, seedUser } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
vi.mock('../../server/utils/notify', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notifySiteRole: vi.fn().mockResolvedValue(undefined),
}))
const sendTemplatedEmail = vi.fn(async (..._args: unknown[]) => ({}))
vi.mock('../../server/utils/email-template', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendTemplatedEmail: (...args: unknown[]) => sendTemplatedEmail(...args),
}))
const scheduleSubscriptionPriceChange = vi.fn(async (opts: { subscriptionId: string }) => {
  if (opts.subscriptionId === 'sub_stripe_broken') throw new Error('Stripe said no')
})
vi.mock('../../server/utils/payments/resolve', () => ({
  getStripeProvider: async () => ({ scheduleSubscriptionPriceChange }),
  resolveStripeProvider: async () => ({ scheduleSubscriptionPriceChange }),
}))

const { clearHostingPlatformCache, HOSTING_PLATFORM_SETTING_KEY } = await import('../../server/utils/hosting-platform')
const { default: banHandler } = await import('../../server/api/v1/admin/customers/[userId]/ban.post')
const { default: resendHandler } = await import('../../server/api/v1/admin/customers/resend-welcome.post')
const { default: migrateHandler } = await import('../../server/api/v1/admin/customers/migrate-price.post')

type Handler = (e: H3Event) => Promise<unknown>

const PRIMARY = 'site-custact-primary'
const SHOP = 'site-custact-shop'
const BLOG = 'site-custact-blog'
let superId: string
let customerId: string
let otherId: string

function ev(opts: { params?: Record<string, string>; body?: unknown } = {}): H3Event {
  return createMockEvent({
    siteId: PRIMARY,
    method: 'POST',
    session: { user: { id: superId, name: 'Op', email: 'op@custact.test' } },
    headers: { host: 'platform.custact.test' },
    ...opts,
  }) as unknown as H3Event
}

const base = { interval: 'month' as const, requestedSubdomain: 'x', requestedSiteName: 'Cara Shop' }

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: PRIMARY, domain: 'platform.custact.test', name: 'Platform', isPrimary: true })
  await seedSite(db, { id: SHOP, domain: 'shop.custact.test', name: 'Cara Shop' })
  await seedSite(db, { id: BLOG, domain: 'blog.custact.test', name: 'Cara Blog' })
  superId = await seedUser(db, { name: 'Op', email: 'op@custact.test' })
  customerId = await seedUser(db, { name: 'Cara', email: 'cara@custact.test' })
  otherId = await seedUser(db, { name: 'Olu', email: 'olu@custact.test' })
  await seedRole(db, superId, PRIMARY, 'super_admin')
  await seedRole(db, customerId, SHOP, 'admin')
  await seedRole(db, customerId, BLOG, 'admin')

  await db.insert(siteSettings).values({ id: 'set-hosting-on', siteId: PRIMARY, key: HOSTING_PLATFORM_SETTING_KEY, value: true })
  clearHostingPlatformCache()

  await db.insert(hostingPlans).values([
    { id: 'plan-old', name: 'Starter', priceMonthly: 5, currency: 'gbp', stripePriceMonthlyId: 'price_old' },
    { id: 'plan-new', name: 'Starter 2027', priceMonthly: 7, currency: 'gbp', stripePriceMonthlyId: 'price_new' },
    { id: 'plan-noprice', name: 'Manual', priceMonthly: null, currency: 'gbp' },
  ])
  await db.insert(hostingSubscriptions).values([
    { id: 'hs-shop', ownerUserId: customerId, hostedSiteId: SHOP, planId: 'plan-old', status: 'active', stripeSubscriptionId: 'sub_stripe_shop', stripePriceId: 'price_old', unitAmountMinor: 500, currency: 'gbp', ...base },
    { id: 'hs-blog', ownerUserId: customerId, hostedSiteId: BLOG, planId: 'plan-old', status: 'active', stripeSubscriptionId: 'sub_stripe_broken', stripePriceId: 'price_old', ...base },
    { id: 'hs-ended', ownerUserId: otherId, hostedSiteId: null, planId: 'plan-old', status: 'canceled', stripeSubscriptionId: 'sub_stripe_ended', ...base },
    { id: 'hs-already', ownerUserId: otherId, hostedSiteId: null, planId: 'plan-new', status: 'trialing', stripeSubscriptionId: 'sub_stripe_already', stripePriceId: 'price_new', ...base },
  ])
  await db.insert(sessions).values({ id: 'sess-cara', token: 'tok-cara', userId: customerId, expiresAt: new Date(Date.now() + 86_400_000).toISOString() })
})

afterAll(teardownTestDb)

describe('POST /api/v1/admin/customers/:userId/ban', () => {
  it("refuses to ban the operator's own account", async () => {
    await expect((banHandler as Handler)(ev({ params: { userId: superId }, body: { banned: true } })))
      .rejects.toMatchObject({ statusCode: 400 })
  })

  it('404s for an unknown account', async () => {
    await expect((banHandler as Handler)(ev({ params: { userId: 'nobody' }, body: { banned: true } })))
      .rejects.toMatchObject({ statusCode: 404 })
  })

  it('bans: signs the person out everywhere and suspends their hosted sites', async () => {
    const res = await (banHandler as Handler)(ev({ params: { userId: customerId }, body: { banned: true, reason: 'Chargebacks' } }))
    expect(res).toEqual({ ok: true, banned: true, suspendedSites: 2 })

    const db = getCurrentTestDb()
    const user = await db.query.users.findFirst({ where: eq(users.id, customerId) })
    expect(user).toMatchObject({ banned: true, banReason: 'Chargebacks' })
    expect(user?.bannedAt).toBeTruthy()
    expect(await db.select().from(sessions).where(eq(sessions.userId, customerId))).toHaveLength(0)

    const siteRows = await db.select({ id: sites.id, status: sites.status }).from(sites)
    expect(siteRows.filter(s => s.status === 'suspended').map(s => s.id).sort()).toEqual([BLOG, SHOP])

    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.resource, 'user'), eq(auditLogs.resourceId, customerId)))
    expect(logs).toHaveLength(1)
  })

  it('unbans without touching sites (reopening them stays a deliberate operator step)', async () => {
    const res = await (banHandler as Handler)(ev({ params: { userId: customerId }, body: { banned: false } }))
    expect(res).toEqual({ ok: true, banned: false, suspendedSites: 0 })
    const db = getCurrentTestDb()
    const user = await db.query.users.findFirst({ where: eq(users.id, customerId) })
    expect(user).toMatchObject({ banned: false, banReason: null, bannedAt: null })
    const shop = await db.query.sites.findFirst({ where: eq(sites.id, SHOP) })
    expect(shop?.status).toBe('suspended')
  })
})

describe('POST /api/v1/admin/customers/resend-welcome', () => {
  it('needs a site or a subscription id', async () => {
    await expect((resendHandler as Handler)(ev({ body: {} }))).rejects.toMatchObject({ statusCode: 422 })
  })

  it("emails the site owner a sign-in link to the site's own domain", async () => {
    sendTemplatedEmail.mockClear()
    const res = await (resendHandler as Handler)(ev({ body: { siteId: SHOP } }))
    expect(res).toEqual({ ok: true })
    expect(sendTemplatedEmail).toHaveBeenCalledTimes(1)
    const msg = sendTemplatedEmail.mock.calls[0]![1] as { to: string; template: { action: { url: string } } }
    expect(msg.to).toBe('cara@custact.test')
    expect(msg.template.action.url).toBe('https://shop.custact.test/_nuxflow/auth/start?return_to=%2Fadmin')
  })

  it('finds the owner through the subscription id too, and 404s for an unknown one', async () => {
    sendTemplatedEmail.mockClear()
    await (resendHandler as Handler)(ev({ body: { subscriptionId: 'hs-blog' } }))
    expect((sendTemplatedEmail.mock.calls[0]![1] as { to: string }).to).toBe('cara@custact.test')
    await expect((resendHandler as Handler)(ev({ body: { subscriptionId: 'hs-nope' } }))).rejects.toMatchObject({ statusCode: 404 })
  })

  it('400s for a site with no hosting subscription', async () => {
    await expect((resendHandler as Handler)(ev({ body: { siteId: PRIMARY } }))).rejects.toMatchObject({ statusCode: 400 })
  })
})

describe('POST /api/v1/admin/customers/migrate-price', () => {
  it('404s for an unknown target plan', async () => {
    await expect((migrateHandler as Handler)(ev({ body: { subscriptionIds: ['hs-shop'], targetPlanId: 'plan-nope' } })))
      .rejects.toMatchObject({ statusCode: 404 })
  })

  it('schedules the change for live subscribers, skips the rest, reports Stripe failures and emails a notice', async () => {
    sendTemplatedEmail.mockClear()
    scheduleSubscriptionPriceChange.mockClear()
    const res = await (migrateHandler as Handler)(ev({
      body: { subscriptionIds: ['hs-shop', 'hs-blog', 'hs-ended', 'hs-already'], targetPlanId: 'plan-new' },
    })) as { migrated: string[]; skipped: Array<{ id: string; reason: string }>; failed: Array<{ id: string; error: string }> }

    expect(res.migrated).toEqual(['hs-shop'])
    expect(res.failed).toEqual([{ id: 'hs-blog', error: 'Stripe said no' }])
    expect(res.skipped).toEqual(expect.arrayContaining([
      { id: 'hs-ended', reason: 'Subscription is canceled' },
      { id: 'hs-already', reason: 'Already on this price' },
    ]))
    expect(scheduleSubscriptionPriceChange).toHaveBeenCalledWith({ subscriptionId: 'sub_stripe_shop', newPriceId: 'price_new', preserveDiscount: true })

    expect(sendTemplatedEmail).toHaveBeenCalledTimes(1)
    const msg = sendTemplatedEmail.mock.calls[0]![1] as { to: string; template: { paragraphs: string[] } }
    expect(msg.to).toBe('cara@custact.test')
    expect(msg.template.paragraphs[0]).toContain('£5.00')
    expect(msg.template.paragraphs[0]).toContain('£7.00')

    const logs = await getCurrentTestDb().select().from(auditLogs).where(eq(auditLogs.resource, 'hosting_subscription_cohort'))
    expect(logs).toHaveLength(1)
  })

  it('skips a plan with no Stripe price for that interval, and sends no email when told not to', async () => {
    sendTemplatedEmail.mockClear()
    const res = await (migrateHandler as Handler)(ev({
      body: { subscriptionIds: ['hs-shop'], targetPlanId: 'plan-noprice', sendNoticeEmail: false },
    })) as { migrated: string[]; skipped: Array<{ id: string; reason: string }> }
    expect(res.migrated).toEqual([])
    expect(res.skipped[0]?.reason).toContain('has no monthly Stripe price')
    expect(sendTemplatedEmail).not.toHaveBeenCalled()
  })

  it('404s while the hosting platform is switched off', async () => {
    const db = getCurrentTestDb()
    await db.update(siteSettings).set({ value: false }).where(eq(siteSettings.id, 'set-hosting-on'))
    clearHostingPlatformCache()
    await expect((migrateHandler as Handler)(ev({ body: { subscriptionIds: ['hs-shop'] } })))
      .rejects.toMatchObject({ statusCode: 404 })
  })
})
