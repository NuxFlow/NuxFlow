/**
 * Integration tests for Super Admin → Customers, Sites owner/billing columns,
 * platform ended-site retention setting, and the nightly prune-ended-sites task.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { hostingPlans, hostingSubscriptions, siteSettings, sites } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'
import type { AdminCustomersResponse } from '../../shared/lib/super-admin-types'
import type { AdminSitesResponse } from '../../shared/lib/admin-site-types'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

vi.mock('../../server/utils/notify', () => ({
  notifySiteRole: vi.fn().mockResolvedValue(undefined),
}))

const { clearHostingPlatformCache, clearHostingSignupOptionsCache, HOSTING_PLATFORM_SETTING_KEY, HOSTING_ENDED_RETENTION_DAYS_KEY } = await import('../../server/utils/hosting-platform')
const { default: customersHandler } = await import('../../server/api/v1/admin/customers/index.get')
const { default: sitesListHandler } = await import('../../server/api/v1/admin/sites/index.get')
const { default: platformGetHandler } = await import('../../server/api/v1/admin/platform/index.get')
const { default: platformPutHandler } = await import('../../server/api/v1/admin/platform/index.put')
const { pruneEndedSites } = await import('../../server/scheduled/prune-ended-sites')

type Handler = (e: H3Event) => Promise<unknown>

const PRIMARY = 'site-cust-primary'
const SITE_ACTIVE = 'site-cust-active'
const SITE_TRIAL = 'site-cust-trial'
const SITE_PASTDUE = 'site-cust-pastdue'
const SITE_ENDED_OLD = 'site-cust-ended-old'
const SITE_ENDED_RECENT = 'site-cust-ended-recent'
const SITE_MANUAL = 'site-cust-manual'

let superId: string
let adminId: string
let ownerA: string
let ownerB: string
let ownerManual: string

async function setPrimarySetting(key: string, value: unknown) {
  const db = getCurrentTestDb()
  await db.delete(siteSettings).where(eq(siteSettings.key, key))
  if (value !== null) {
    await db.insert(siteSettings).values({ id: `set-${key}`, siteId: PRIMARY, key, value })
  }
  clearHostingPlatformCache()
  clearHostingSignupOptionsCache()
}

function ev(userId: string, opts: { siteId?: string; body?: unknown } = {}) {
  return createMockEvent({
    siteId: opts.siteId ?? PRIMARY,
    session: { user: { id: userId, name: 'U', email: 'u@example.com' } },
    body: opts.body,
  }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: PRIMARY, name: 'Primary', domain: 'primary.cust.test', isPrimary: true })
  await seedSite(db, { id: SITE_ACTIVE, name: 'Bakery', domain: 'bakery.cust.test' })
  await seedSite(db, { id: SITE_TRIAL, name: 'Studio', domain: 'studio.cust.test' })
  await seedSite(db, { id: SITE_PASTDUE, name: 'Cafe', domain: 'cafe.cust.test' })
  await seedSite(db, { id: SITE_ENDED_OLD, name: 'Old Shop', domain: 'oldshop.cust.test', status: 'maintenance' })
  await seedSite(db, { id: SITE_ENDED_RECENT, name: 'Recent Shop', domain: 'recentshop.cust.test', status: 'maintenance' })
  await seedSite(db, { id: SITE_MANUAL, name: 'Manual Site', domain: 'manual.cust.test' })

  superId = await seedUser(db, { name: 'Super Op', email: 'super@cust.test' })
  adminId = await seedUser(db, { name: 'Site Admin', email: 'admin@cust.test' })
  ownerA = await seedUser(db, { name: 'Alice Baker', email: 'alice@bakery.test' })
  ownerB = await seedUser(db, { name: 'Bob Cafe', email: 'bob@cafe.test' })
  ownerManual = await seedUser(db, { name: 'Manny Manual', email: 'manny@manual.test' })

  await seedRole(db, superId, PRIMARY, 'super_admin')
  await seedRole(db, adminId, PRIMARY, 'admin')
  await seedRole(db, ownerManual, SITE_MANUAL, 'admin')

  await db.insert(hostingPlans).values([
    { id: 'plan-gbp', name: 'Pro GBP', currency: 'gbp', priceMonthly: 20, priceYearly: 240, isPublic: true },
    { id: 'plan-usd', name: 'Pro USD', currency: 'usd', priceMonthly: 30, priceYearly: 300, isPublic: true },
  ])

  await db.insert(hostingSubscriptions).values([
    {
      id: 'sub-active-monthly',
      ownerUserId: ownerA,
      planId: 'plan-gbp',
      interval: 'month',
      status: 'active',
      requestedSubdomain: 'bakery',
      requestedSiteName: 'Bakery',
      hostedSiteId: SITE_ACTIVE,
      stripeCustomerId: 'cus_a',
      stripeSubscriptionId: 'sub_a',
      currentPeriodEnd: '2026-12-26T00:00:00.000Z',
    },
    {
      id: 'sub-trial',
      ownerUserId: ownerA,
      planId: 'plan-usd',
      interval: 'year',
      status: 'trialing',
      requestedSubdomain: 'studio',
      requestedSiteName: 'Studio',
      hostedSiteId: SITE_TRIAL,
      stripeCustomerId: 'cus_a',
      stripeSubscriptionId: 'sub_trial',
    },
    {
      id: 'sub-pastdue',
      ownerUserId: ownerB,
      planId: 'plan-usd',
      interval: 'year',
      status: 'past_due',
      requestedSubdomain: 'cafe',
      requestedSiteName: 'Cafe',
      hostedSiteId: SITE_PASTDUE,
      stripeCustomerId: 'cus_b',
      stripeSubscriptionId: 'sub_b',
      pastDueSince: '2026-11-20T00:00:00.000Z',
    },
    {
      id: 'sub-ended-old',
      ownerUserId: ownerB,
      planId: 'plan-gbp',
      interval: 'month',
      status: 'canceled',
      requestedSubdomain: 'oldshop',
      requestedSiteName: 'Old Shop',
      hostedSiteId: SITE_ENDED_OLD,
      pausedForNonPayment: true,
      currentPeriodEnd: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01 00:00:00',
    },
    {
      id: 'sub-ended-recent',
      ownerUserId: ownerB,
      planId: 'plan-gbp',
      interval: 'month',
      status: 'canceled',
      requestedSubdomain: 'recentshop',
      requestedSiteName: 'Recent Shop',
      hostedSiteId: SITE_ENDED_RECENT,
      pausedForNonPayment: true,
      currentPeriodEnd: '2026-11-20T00:00:00.000Z',
      updatedAt: '2026-11-20 00:00:00',
    },
    {
      id: 'sub-abandoned',
      ownerUserId: ownerA,
      planId: 'plan-gbp',
      interval: 'month',
      status: 'checkout',
      requestedSubdomain: 'neverpaid',
      requestedSiteName: 'Never Paid',
      hostedSiteId: null,
    },
  ])
})

afterAll(teardownTestDb)

beforeEach(async () => {
  await setPrimarySetting(HOSTING_PLATFORM_SETTING_KEY, true)
  await setPrimarySetting(HOSTING_ENDED_RETENTION_DAYS_KEY, null)
})

describe('GET /api/v1/admin/customers', () => {
  it('requires super admin and hosting platform enabled', async () => {
    await expect((customersHandler as Handler)(ev(adminId))).rejects.toMatchObject({ statusCode: 403 })
    await setPrimarySetting(HOSTING_PLATFORM_SETTING_KEY, null)
    await expect((customersHandler as Handler)(ev(superId))).rejects.toMatchObject({ statusCode: 404 })
  })

  it('returns summary counts, MRR by currency, owners, sites, and retention dates', async () => {
    await setPrimarySetting(HOSTING_ENDED_RETENTION_DAYS_KEY, 30)
    const res = await (customersHandler as Handler)(ev(superId)) as AdminCustomersResponse

    expect(res.endedSiteRetentionDays).toBe(30)
    expect(res.summary).toEqual({
      totalCustomers: 2,
      activeCount: 1,
      trialingCount: 1,
      pastDueCount: 1,
      pausedOrEndedCount: 2,
      abandonedCheckoutCount: 1,
      mrrByCurrency: { GBP: 20 },
    })

    const activeRow = res.subscriptions.find(r => r.id === 'sub-active-monthly')
    expect(activeRow?.owner?.email).toBe('alice@bakery.test')
    expect(activeRow?.site?.domain).toBe('bakery.cust.test')
    expect(activeRow?.monthlyRevenue).toBe(20)
    expect(activeRow?.scheduledDeletionAt).toBeNull()

    const abandonedRow = res.subscriptions.find(r => r.id === 'sub-abandoned')
    expect(abandonedRow?.abandonedCheckout).toBe(true)
    expect(abandonedRow?.site).toBeNull()

    const oldEndedRow = res.subscriptions.find(r => r.id === 'sub-ended-old')
    expect(oldEndedRow?.scheduledDeletionAt).toBe('2026-10-31T00:00:00.000Z')
  })
})

describe('GET /api/v1/admin/sites owner and billing columns', () => {
  it('attaches paying owner + billing to hosted sites and falls back to admin role for manual sites', async () => {
    const res = await (sitesListHandler as Handler)(ev(superId)) as AdminSitesResponse
    const bakery = res.sites.find(s => s.id === SITE_ACTIVE)
    expect(bakery?.owner).toMatchObject({ name: 'Alice Baker', email: 'alice@bakery.test' })
    expect(bakery?.billing).toMatchObject({ subscriptionId: 'sub-active-monthly', status: 'active', interval: 'month' })

    const manual = res.sites.find(s => s.id === SITE_MANUAL)
    expect(manual?.owner).toMatchObject({ name: 'Manny Manual', email: 'manny@manual.test' })
    expect(manual?.billing).toBeNull()
  })
})

describe('Platform ended-site retention setting', () => {
  it('validates, saves, reads, and clears endedSiteRetentionDays', async () => {
    await expect((platformPutHandler as Handler)(ev(superId, { body: { endedSiteRetentionDays: 3 } })))
      .rejects.toMatchObject({ statusCode: 422 })

    await (platformPutHandler as Handler)(ev(superId, { body: { endedSiteRetentionDays: 45 } }))
    const afterSet = await (platformGetHandler as Handler)(ev(superId)) as { endedSiteRetentionDays: number | null }
    expect(afterSet.endedSiteRetentionDays).toBe(45)

    await (platformPutHandler as Handler)(ev(superId, { body: { endedSiteRetentionDays: null } }))
    const afterClear = await (platformGetHandler as Handler)(ev(superId)) as { endedSiteRetentionDays: number | null }
    expect(afterClear.endedSiteRetentionDays).toBeNull()
  })
})

describe('pruneEndedSites scheduled task', () => {
  it('does nothing when retention is disabled', async () => {
    const result = await pruneEndedSites(new Date('2026-11-26T03:00:00.000Z'))
    expect(result.skipped).toBe('retention disabled')
    expect(result.deleted).toEqual([])
  })

  it('deletes only ended sites past the retention window and keeps recent/active sites and billing history', async () => {
    await setPrimarySetting(HOSTING_ENDED_RETENTION_DAYS_KEY, 30)
    const db = getCurrentTestDb()

    const result = await pruneEndedSites(new Date('2026-11-26T03:00:00.000Z'))
    expect(result.deleted).toEqual(['oldshop.cust.test'])
    expect(result.failed).toEqual([])

    // Old ended site is deleted, recent ended site and active site remain.
    expect(await db.query.sites.findFirst({ where: eq(sites.id, SITE_ENDED_OLD) })).toBeUndefined()
    expect(await db.query.sites.findFirst({ where: eq(sites.id, SITE_ENDED_RECENT) })).toBeDefined()
    expect(await db.query.sites.findFirst({ where: eq(sites.id, SITE_ACTIVE) })).toBeDefined()
    // Billing history row is preserved.
    expect(await db.query.hostingSubscriptions.findFirst({ where: eq(hostingSubscriptions.id, 'sub-ended-old') })).toBeDefined()
  })
})
