/**
 * EU data storage for hosting customers (eu-storage.ts, hosting-billing.ts): choosing it at
 * sign-up is refused before payment when no EU place has room, a paid EU site is never
 * created anywhere else, and My hosting says where a site is stored and can ask for a move.
 * Stripe and the pools are fakes.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { hostingPlans, hostingSubscriptions, sites } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedRole, seedSetting, seedSite, seedUser } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({ useDb: () => getCurrentTestDb(), getD1: () => null }))
vi.mock('../../server/utils/webpush', () => ({
  broadcastPushToSite: vi.fn().mockResolvedValue(undefined),
  sendPushToUser: vi.fn().mockResolvedValue(undefined),
}))
const mockSendEmail = vi.fn().mockResolvedValue(undefined)
vi.mock('../../server/utils/email-template', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendTemplatedEmail: (...args: unknown[]) => mockSendEmail(...args),
}))
vi.mock('../../server/utils/accounts-origin', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isCentralAuth: () => true,
  isAccountsHost: (event: { _headers?: Record<string, string> }) => event._headers?.host === 'accounts.test',
  accountsUrl: (path: string) => `https://accounts.test${path}`,
}))
const notified: string[] = []
vi.mock('../../server/utils/notify', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notifySiteRole: async (_e: unknown, opts: { title: string }) => { notified.push(opts.title) },
}))
const createCheckoutSession = vi.fn(async (_opts: { metadata?: Record<string, string>; cancelUrl: string }) => ({ id: `cs_${ulid()}`, url: 'https://checkout.stripe.test/pay' }))
const fakeStripe = {
  findCustomerForSite: async () => null,
  findHostingCustomer: async () => null,
  createHostingCustomer: async () => ({ id: 'cus_1' }),
  createCheckoutSession,
}
vi.mock('../../server/utils/payments/resolve', () => ({
  resolveStripeProvider: async () => fakeStripe,
  getStripeProvider: async () => fakeStripe,
}))

let dataJurisdiction = ''
const realRuntimeConfig = globalThis.useRuntimeConfig
globalThis.useRuntimeConfig = (() => ({ ...realRuntimeConfig(), hostingSitesDomain: 'sites.test', dataJurisdiction })) as typeof globalThis.useRuntimeConfig

const { startHostingCheckout, syncHostingSubscription, listCustomerHosting, requestEuStorage } = await import('../../server/utils/hosting-billing')
const { default: hostingInfo } = await import('../../server/api/accounts/hosting/index.get')
const { clearEuStorageCache, euStorageAvailable, pickEuPlace } = await import('../../server/utils/eu-storage')
const { POOL_CAPACITY_SETTING_KEY } = await import('../../server/utils/pools')
const { POOL_PROTOCOL } = await import('../../server/utils/pool-admin')

const PRIMARY = 'site-eu-primary'
let customerId: string
let strangerId: string

type SiteRow = { id: string; name: string; domain: string; status: string; hostingPlanId: string | null }

function fakePool(poolId: string, jurisdiction: string | null | undefined, opts: { siteCount?: number } = {}) {
  const here = new Map<string, SiteRow>()
  return {
    here,
    down: false,
    stub: {} as Record<string, unknown>,
    build() {
      const up = <T>(fn: (input: never) => T) => async (input: never) => {
        if (this.down) throw new Error('unreachable')
        return fn(input)
      }
      this.stub = {
        status: up(() => ({ protocol: POOL_PROTOCOL, poolId, jurisdiction, commit: null, release: null, siteCount: opts.siteCount ?? here.size, lastMigration: null, settingsReceivedAt: null })),
        listSites: up(() => [...here.values()].map(s => ({ ...s, createdAt: '' }))),
        setPlans: up(() => ({ stored: 0 })),
        createSite: up(({ site }: { site: SiteRow }) => {
          here.set(site.id, { ...site, status: 'active' })
          return { created: true, pending: false }
        }),
        getSite: up(({ siteId }: { siteId: string }) => here.get(siteId) ?? null),
      }
      return this
    },
  }.build()
}

function primaryEvent(pools: Record<string, unknown>): H3Event {
  const event = createMockEvent({ siteId: PRIMARY, headers: { host: 'platform.test' } }) as unknown as H3Event
  const kv = new Map<string, string>()
  event.context.cloudflare = {
    env: { PLUGIN_KV: { put: async (k: string, v: string) => { kv.set(k, v) }, delete: async (k: string) => { kv.delete(k) }, get: async (k: string) => kv.get(k) ?? null }, ...pools },
    context: { waitUntil: () => {} },
  } as never
  return event
}
function ctx(pools: Record<string, unknown>) {
  return {
    db: getCurrentTestDb(),
    primary: { id: PRIMARY, name: 'Platform', domain: 'platform.test', status: 'active' as const, isPrimary: true },
    primaryEvent: primaryEvent(pools),
  } as unknown as Parameters<typeof syncHostingSubscription>[0]
}
const cara = () => ({ id: customerId, email: 'cara@eu.test', name: 'Cara' })
const order = (subdomain: string, extra: Record<string, unknown> = {}) => ({
  user: cara(), planId: 'plan-eu', interval: 'month' as const, subdomain, siteName: `Shop ${subdomain}`, template: 'blank', dataLocation: 'eu' as const, ...extra,
}) as unknown as Parameters<typeof startHostingCheckout>[1]

const stripeSub = (id: string, rowId: string, status = 'active') => ({
  id, status, customer: 'cus_1', cancel_at_period_end: false, metadata: { hostingSubscriptionId: rowId },
  items: { data: [{ price: { id: 'price_eu' }, current_period_end: 1_900_000_000 }] },
}) as never

async function signUp(subdomain: string, dataLocation: 'eu' | null, planId = 'plan-eu') {
  const id = ulid()
  await getCurrentTestDb().insert(hostingSubscriptions).values({
    id, ownerUserId: customerId, planId, interval: 'month', status: 'checkout', requestedSubdomain: subdomain, requestedSiteName: `Shop ${subdomain}`, dataLocation,
  })
  return id
}
const rowOf = async (id: string) => (await getCurrentTestDb().select().from(hostingSubscriptions).where(eq(hostingSubscriptions.id, id)))[0]!

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: PRIMARY, domain: 'platform.test', isPrimary: true, setupCompleted: true })
  await seedSetting(db, PRIMARY, 'platform.hosting_enabled', 'true')
  await seedRole(db, await seedUser(db, { email: 'op@eu.test' }), PRIMARY, 'super_admin')
  customerId = await seedUser(db, { email: 'cara@eu.test', name: 'Cara' })
  strangerId = await seedUser(db, { email: 'sam@eu.test', name: 'Sam' })
  await db.insert(hostingPlans).values([
    // Its own pool isn't in the EU, which is the case that would go wrong quietly.
    { id: 'plan-eu', name: 'Business', priceMonthly: 20, stripePriceMonthlyId: 'price_eu', defaultPoolId: 'world', allowEuStorage: true, isPublic: true },
    { id: 'plan-plain', name: 'Starter', stripePriceMonthlyId: 'price_plain', isPublic: true },
  ])
})
afterAll(async () => {
  globalThis.useRuntimeConfig = realRuntimeConfig
  await teardownTestDb()
})
beforeEach(() => {
  clearEuStorageCache()
  notified.length = 0
  createCheckoutSession.mockClear()
  mockSendEmail.mockClear()
  dataJurisdiction = ''
})

describe('finding a place in the EU', () => {
  it('prefers the plan\'s own pool, and never offers one that isn\'t known to be in the EU', async () => {
    const pools = { POOL_WORLD: fakePool('world', null).stub, POOL_OLD: fakePool('old', undefined).stub, POOL_EUA: fakePool('eua', 'eu').stub, POOL_EUB: fakePool('eub', 'eu').stub }
    expect(await pickEuPlace(primaryEvent(pools), 'eub')).toEqual({ poolId: 'eub', hasRoom: true })
    expect((await pickEuPlace(primaryEvent(pools), 'world'))?.poolId).toMatch(/^eu[ab]$/)
    expect(await pickEuPlace(primaryEvent({ POOL_WORLD: pools.POOL_WORLD, POOL_OLD: pools.POOL_OLD }), 'world')).toBeNull()
  })

  it('counts the control plane only when its own data is in the EU', async () => {
    expect(await euStorageAvailable(primaryEvent({}))).toBe(false)
    clearEuStorageCache()
    dataJurisdiction = 'eu'
    expect(await euStorageAvailable(primaryEvent({}))).toBe(true)
  })
})

describe('where sign-up starts', () => {
  const suggestionFor = async (country: string | null) => {
    clearEuStorageCache()
    const event = createMockEvent({ siteId: null, headers: { host: 'accounts.test', ...(country ? { 'cf-ipcountry': country } : {}) } } as never)
    return await (hostingInfo as unknown as (e: unknown) => Promise<{ enabled: boolean; suggestEuStorage?: boolean }>)(event)
  }

  it('is the EU for the UK and Europe, and standard for everyone else', async () => {
    dataJurisdiction = 'eu'
    for (const country of ['GB', 'FR', 'CH', 'NO']) expect(await suggestionFor(country)).toMatchObject({ enabled: true, suggestEuStorage: true })
    // "T1" is Tor and "XX" unknown: nothing is assumed about either.
    for (const country of ['US', 'AU', 'XX', 'T1', null]) expect(await suggestionFor(country)).toMatchObject({ enabled: true, suggestEuStorage: false })
  })

  it('is standard everywhere while nothing in the EU has room', async () => {
    expect(await suggestionFor('GB')).toMatchObject({ enabled: true, suggestEuStorage: false })
  })
})

describe('choosing the EU at sign-up', () => {
  it('keeps a choice of standard storage on the way back from Stripe', async () => {
    await startHostingCheckout(ctx({}), order('lilies', { dataLocation: null }))
    expect(createCheckoutSession.mock.calls[0]![0].cancelUrl).toContain('data=standard')
    await getCurrentTestDb().delete(hostingSubscriptions)
  })

  it('is kept on the sign-up and on the way back from Stripe', async () => {
    await startHostingCheckout(ctx({ POOL_EUA: fakePool('eua', 'eu').stub }), order('tulips'))
    const opts = createCheckoutSession.mock.calls[0]![0]
    expect(opts.metadata).toMatchObject({ dataLocation: 'eu' })
    expect(opts.cancelUrl).toContain('data=eu')
    expect((await rowOf(opts.metadata!.hostingSubscriptionId!)).dataLocation).toBe('eu')
  })

  it('stops before payment when nothing in the EU has room, and tells the operator', async () => {
    await getCurrentTestDb().delete(hostingSubscriptions)
    await expect(startHostingCheckout(ctx({ POOL_WORLD: fakePool('world', null).stub }), order('roses')))
      .rejects.toMatchObject({ statusCode: 409, data: { code: 'eu_unavailable' } })
    expect(createCheckoutSession).not.toHaveBeenCalled()
    expect(await getCurrentTestDb().select().from(hostingSubscriptions)).toEqual([])
    expect(notified).toEqual(['EU sign-up turned away'])
  })

  it('is refused on a plan without it', async () => {
    await expect(startHostingCheckout(ctx({ POOL_EUA: fakePool('eua', 'eu').stub }), order('lilies', { planId: 'plan-plain' })))
      .rejects.toMatchObject({ statusCode: 422 })
    expect(createCheckoutSession).not.toHaveBeenCalled()
  })
})

describe('creating a site that was paid for with EU storage', () => {
  it('goes to the EU pool even though the plan\'s own pool is elsewhere', async () => {
    const world = fakePool('world', null)
    const eu = fakePool('eua', 'eu')
    const row = await syncHostingSubscription(ctx({ POOL_WORLD: world.stub, POOL_EUA: eu.stub }), stripeSub('sub_a', await signUp('bakery', 'eu')))
    expect(eu.here.get(row!.hostedSiteId!)?.domain).toBe('bakery.sites.test')
    expect(world.here.size).toBe(0)
  })

  it('leaves ordinary sign-ups in the plan\'s own pool', async () => {
    const world = fakePool('world', null)
    const eu = fakePool('eua', 'eu')
    await syncHostingSubscription(ctx({ POOL_WORLD: world.stub, POOL_EUA: eu.stub }), stripeSub('sub_b', await signUp('florist', null)))
    expect([world.here.size, eu.here.size]).toEqual([1, 0])
  })

  it('waits for the EU pool rather than going elsewhere, and is made once when it\'s back', async () => {
    const world = fakePool('world', null)
    const eu = fakePool('eua', 'eu')
    const pools = { POOL_WORLD: world.stub, POOL_EUA: eu.stub }
    const id = await signUp('cafe', 'eu')
    eu.down = true
    await expect(syncHostingSubscription(ctx(pools), stripeSub('sub_c', id))).rejects.toMatchObject({ statusCode: 503 })
    expect(notified).toContain('Waiting for an EU pool: Shop cafe')
    expect(world.here.size).toBe(0)
    expect(await getCurrentTestDb().select().from(sites).where(eq(sites.domain, 'cafe.sites.test'))).toEqual([])

    eu.down = false
    await syncHostingSubscription(ctx(pools), stripeSub('sub_c', id))
    await syncHostingSubscription(ctx(pools), stripeSub('sub_c', id))
    expect([...eu.here.values()].map(s => s.domain)).toEqual(['cafe.sites.test'])
  })

  it('still takes a paid customer when the EU pool filled up after checkout', async () => {
    await seedSetting(getCurrentTestDb(), PRIMARY, POOL_CAPACITY_SETTING_KEY, { eua: { maxSites: 1 } })
    const eu = fakePool('eua', 'eu', { siteCount: 1 })
    expect(await pickEuPlace(primaryEvent({ POOL_EUA: eu.stub }), null)).toEqual({ poolId: 'eua', hasRoom: false })
    const row = await syncHostingSubscription(ctx({ POOL_EUA: eu.stub }), stripeSub('sub_d', await signUp('deli', 'eu')))
    expect(eu.here.has(row!.hostedSiteId!)).toBe(true)
    expect(notified).toContain('EU pool over its limit')
  })
})

describe('My hosting', () => {
  it('says where a site is stored, and says nothing when its pool doesn\'t', async () => {
    const eu = fakePool('eua', 'eu')
    const old = fakePool('old', undefined)
    const pools = { POOL_EUA: eu.stub, POOL_OLD: old.stub }
    const inEu = await syncHostingSubscription(ctx(pools), stripeSub('sub_e', await signUp('garage', 'eu')))
    const find = async () => (await listCustomerHosting(getCurrentTestDb(), customerId, primaryEvent(pools))).find(s => s.id === inEu!.id)
    expect(await find()).toMatchObject({ storedIn: 'eu', euRequested: true, euAllowed: true, plan: { id: 'plan-eu', name: 'Business' } })
    eu.down = true
    clearEuStorageCache()
    expect((await find().catch(() => undefined))?.storedIn).not.toBe('eu')
  })

  it('asks the operator once for a site that isn\'t in the EU', async () => {
    const world = fakePool('world', null)
    const pools = { POOL_WORLD: world.stub, POOL_EUA: fakePool('eua', 'eu').stub }
    const row = (await syncHostingSubscription(ctx(pools), stripeSub('sub_f', await signUp('barber', null))))!
    notified.length = 0
    const list = await listCustomerHosting(getCurrentTestDb(), customerId, primaryEvent(pools))
    expect(list.find(s => s.id === row.id)).toMatchObject({ storedIn: null, euRequested: false })

    await requestEuStorage(ctx(pools), { subscriptionId: row.id, user: cara() })
    await requestEuStorage(ctx(pools), { subscriptionId: row.id, user: cara() })
    expect(notified).toEqual(['EU storage requested: Shop barber'])
    expect((await rowOf(row.id)).dataLocation).toBe('eu')

    await expect(requestEuStorage(ctx(pools), { subscriptionId: row.id, user: { id: strangerId, email: 'sam@eu.test' } })).rejects.toMatchObject({ statusCode: 404 })
  })

  it('refuses a request for a site already there, or on a plan without it', async () => {
    const pools = { POOL_EUA: fakePool('eua', 'eu').stub }
    const row = (await syncHostingSubscription(ctx(pools), stripeSub('sub_g', await signUp('tailor', 'eu'))))!
    const ask = () => requestEuStorage(ctx(pools), { subscriptionId: row.id, user: cara() })
    await expect(ask()).rejects.toMatchObject({ statusCode: 409 })
    await getCurrentTestDb().update(hostingSubscriptions).set({ planId: 'plan-plain' }).where(eq(hostingSubscriptions.id, row.id))
    await expect(ask()).rejects.toMatchObject({ statusCode: 403, data: { code: 'plan_feature' } })
  })
})
