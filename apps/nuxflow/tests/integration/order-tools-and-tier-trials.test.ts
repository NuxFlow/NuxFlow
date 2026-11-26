import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import type * as ShopCheckout from '../../server/utils/shop-checkout'
import { eq } from 'drizzle-orm'
import { membershipTiers, orderLines, orders } from '@nuxflow/db/schema'
import { ulid } from 'ulid'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const mockSendOrderConfirmation = vi.fn().mockResolvedValue(undefined)
vi.mock('../../server/utils/shop-checkout', async (importOriginal) => {
  const mod = await importOriginal<typeof ShopCheckout>()
  return {
    ...mod,
    sendOrderConfirmation: (...args: unknown[]) => mockSendOrderConfirmation(...args),
  }
})

const { default: ordersGetHandler } = await import('../../server/api/v1/orders/index.get')
const { default: ordersPostHandler } = await import('../../server/api/v1/orders/index.post')
const { default: tierCreateHandler } = await import('../../server/api/v1/memberships/index.post')
const { default: tierPatchHandler } = await import('../../server/api/v1/memberships/[id].patch')

const SITE = 'site-ordtools-01'
let adminId: string
let orderId: string
let digitalLineId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()

  await seedSite(db, { id: SITE, domain: 'ordtools.localhost' })
  adminId = await seedUser(db, { email: 'admin@ordtools.test', name: 'Admin' })
  await seedRole(db, adminId, SITE, 'admin')

  orderId = ulid()
  digitalLineId = ulid()
  await db.insert(orders).values([
    {
      id: orderId,
      siteId: SITE,
      number: 1001,
      status: 'paid',
      email: 'alice@example.com',
      name: 'Alice',
      currency: 'GBP',
      totalMinor: 2500,
      paidAt: '2026-11-20T10:00:00.000Z',
    },
    {
      id: ulid(),
      siteId: SITE,
      number: 1002,
      status: 'paid',
      email: 'alice@example.com',
      name: 'Alice',
      currency: 'GBP',
      totalMinor: 1500,
      refundedMinor: 500,
      paidAt: '2026-11-22T10:00:00.000Z',
    },
  ])
  await db.insert(orderLines).values({
    id: digitalLineId,
    orderId,
    siteId: SITE,
    kind: 'product',
    name: 'E-book PDF',
    quantity: 1,
    unitMinor: 2500,
    totalMinor: 2500,
    isDigital: true,
    downloads: 5,
  })
})

afterAll(teardownTestDb)

type Handler = (e: H3Event) => Promise<unknown>

function adminEvent(opts: { body?: unknown; params?: Record<string, string>; query?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: adminId, name: 'Admin', email: 'admin@ordtools.test' } },
    ...opts,
  }) as unknown as H3Event
}

describe('Order admin tools (notes, resend receipt, reset downloads, customers)', () => {
  it('saves internal notes on an order', async () => {
    const res = await (ordersPostHandler as Handler)(adminEvent({
      body: { action: 'save-note', id: orderId, note: 'VIP customer — ship express' },
    })) as { order: { notes: string } }
    expect(res.order.notes).toBe('VIP customer — ship express')

    const row = await getCurrentTestDb().query.orders.findFirst({ where: eq(orders.id, orderId) })
    expect(row?.notes).toBe('VIP customer — ship express')
  })

  it('resends the order receipt email', async () => {
    mockSendOrderConfirmation.mockClear()
    const res = await (ordersPostHandler as Handler)(adminEvent({
      body: { action: 'resend-receipt', id: orderId },
    })) as { sent: boolean }
    expect(res.sent).toBe(true)
    expect(mockSendOrderConfirmation).toHaveBeenCalledTimes(1)
  })

  it('resets download counts on digital lines', async () => {
    const res = await (ordersPostHandler as Handler)(adminEvent({
      body: { action: 'reset-downloads', id: orderId, lineId: digitalLineId },
    })) as { reset: number }
    expect(res.reset).toBe(1)

    const line = await getCurrentTestDb().query.orderLines.findFirst({ where: eq(orderLines.id, digitalLineId) })
    expect(line?.downloads).toBe(0)
  })

  it('aggregates customers across paid orders', async () => {
    const res = await (ordersGetHandler as Handler)(adminEvent({
      query: { view: 'customers' },
    })) as { total: number; customers: Array<{ email: string; orderCount: number; totalMinor: number }> }
    expect(res.total).toBe(1)
    expect(res.customers[0]).toMatchObject({
      email: 'alice@example.com',
      orderCount: 2,
      totalMinor: 3500,
    })
  })
})

describe('Membership tiers — coupons and free trials', () => {
  it('stores allowPromotionCodes and trialPeriodDays on recurring tiers and clears trials on one-time tiers', async () => {
    const created = await (tierCreateHandler as Handler)(adminEvent({
      body: {
        name: 'Pro',
        price: 0,
        currency: 'GBP',
        interval: 'month',
        allowPromotionCodes: true,
        trialPeriodDays: 14,
      },
    })) as { id: string; allowPromotionCodes: boolean; trialPeriodDays: number | null }

    expect(created.allowPromotionCodes).toBe(true)
    expect(created.trialPeriodDays).toBe(14)

    const patched = await (tierPatchHandler as Handler)(adminEvent({
      params: { id: created.id },
      body: { interval: 'one_time', allowPromotionCodes: true },
    })) as { trialPeriodDays: number | null; allowPromotionCodes: boolean }

    expect(patched.trialPeriodDays).toBeNull()
    expect(patched.allowPromotionCodes).toBe(true)

    const row = await getCurrentTestDb().query.membershipTiers.findFirst({ where: eq(membershipTiers.id, created.id) })
    expect(row?.trialPeriodDays).toBeNull()
    expect(row?.allowPromotionCodes).toBe(true)
  })
})
