/**
 * The basket and checkout (Stage 2 of the shop): prices and stock checked again on the
 * server, stock taken while the visitor pays so the last one can't be sold twice, given back
 * when they don't, late payments, the receipt, the customer's own order link and downloads.
 * Stripe is the only thing not real here.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import type * as SettingsModule from '../../server/utils/settings'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { notifications, orderLines, orders, productVariants } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedRole, seedSetting, seedSite, seedUser } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
vi.mock('../../server/utils/rate-limit', () => ({ rateLimit: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../../server/utils/edge-cache', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  purgeContentCache: vi.fn().mockResolvedValue(undefined),
  purgeAllPublicPages: vi.fn().mockResolvedValue(undefined),
  withEdgeCache: (_e: unknown, _ttl: number, build: () => unknown) => build(),
}))
vi.mock('../../server/utils/embeddings', () => ({
  upsertContentEmbedding: vi.fn().mockResolvedValue(undefined),
  deleteContentEmbedding: vi.fn().mockResolvedValue(undefined),
}))

const { mockSend, stripe } = vi.hoisted(() => ({
  mockSend: vi.fn().mockResolvedValue({ messageId: 'm-1' }),
  stripe: { createOrderCheckout: vi.fn(), refundPayment: vi.fn(), getCheckoutSession: vi.fn(), expireCheckoutSession: vi.fn(), getCheckoutPromotionCodes: vi.fn() },
}))
vi.mock('../../server/utils/email', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendEmailWithConfig: mockSend,
}))
vi.mock('../../server/utils/payments/stripe', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  StripeProvider: vi.fn().mockImplementation(function () { return stripe }),
}))
vi.mock('../../server/utils/settings', async (importOriginal) => {
  const original = await importOriginal<typeof SettingsModule>()
  return {
    ...original,
    resolveStringSetting: async (event: H3Event, key: string, envKey?: string) => {
      if (key === 'payments.stripe_secret_key' || key === 'payments.stripe_webhook_secret') return 'configured'
      return original.resolveStringSetting(event, key, envKey)
    },
  }
})

const { default: shopPost } = await import('../../server/api/v1/shop/index.post')
const { default: createContent } = await import('../../server/api/v1/content/index.post')
const { default: publicShopPost } = await import('../../server/api/public/shop/index.post')
const { default: publicShopGet } = await import('../../server/api/public/shop/index.get')
const { handleOneOffCheckoutCompleted, handleOneOffCheckoutExpired, handleChargeRefunded } = await import('../../server/utils/booking-webhooks')
const { sweepShopHolds } = await import('../../server/scheduled/shop-holds')
const { customerOrderList, orderToken, releaseOrderStock } = await import('../../server/utils/shop-checkout')
const { listBookingsFor } = await import('../../server/utils/event-rsvp/my-bookings')
const { downloadToken, serveDownload, uploadVariantFile } = await import('../../server/utils/shop-downloads')
const { default: ordersPost } = await import('../../server/api/v1/orders/index.post')
const { default: ordersGet } = await import('../../server/api/v1/orders/index.get')
const { default: deleteContent } = await import('../../server/api/v1/content/[id].delete')
const { default: patchContent } = await import('../../server/api/v1/content/[id].patch')
const { createOrder } = await import('../../server/utils/orders')

type Handler = (e: H3Event) => Promise<unknown>
type Order = typeof orders.$inferSelect

const SITE = 'site-checkout-01'
let adminId: string
let seq = 0

const db = () => getCurrentTestDb()

// A media bucket in memory, for download files.
const files = new Map<string, { data: Uint8Array; meta?: { httpMetadata?: { contentType?: string; contentDisposition?: string } } }>()
const bucket = {
  put: vi.fn(async (key: string, data: Uint8Array, meta?: { httpMetadata?: { contentType?: string; contentDisposition?: string } }) => { files.set(key, { data, meta }) }),
  get: vi.fn(async (key: string) => {
    const f = files.get(key)
    if (!f) return null
    return {
      size: f.data.byteLength,
      body: new ReadableStream({ start(c) { c.enqueue(f.data); c.close() } }),
      writeHttpMetadata(h: Headers) {
        h.set('Content-Type', f.meta?.httpMetadata?.contentType ?? 'application/octet-stream')
        if (f.meta?.httpMetadata?.contentDisposition) h.set('Content-Disposition', f.meta.httpMetadata.contentDisposition)
      },
    }
  }),
  delete: vi.fn(async (keys: string | string[]) => { for (const k of [keys].flat()) files.delete(k) }),
}

function ev(opts: { userId?: string; body?: unknown; params?: Record<string, string>; query?: Record<string, string>; method?: string } = {}) {
  const event = createMockEvent({
    siteId: SITE,
    session: opts.userId ? { user: { id: opts.userId, name: 'U', email: 'u@checkout.test' } } : undefined,
    body: opts.body,
    params: opts.params,
    query: opts.query,
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
    headers: { host: 'checkout.localhost', 'cf-connecting-ip': '203.0.113.5' },
  }) as unknown as { context: Record<string, unknown> }
  event.context.cloudflare = { env: { MEDIA_BUCKET: bucket }, context: { waitUntil: (p: Promise<unknown>) => { void p.catch(() => null) } } }
  return event as unknown as H3Event
}

interface VariantIn { stock?: number | null; priceMinor?: number; kind?: 'physical' | 'digital'; options?: string[]; weightGrams?: number | null }

/** A published product with the given variants; returns their ids. */
async function product(variants: VariantIn[], optionNames: string[] = []) {
  const vs = variants.map(v => ({ id: ulid(), sku: null, options: v.options ?? [], priceMinor: v.priceMinor ?? 1000, compareAtMinor: null, stock: v.stock === undefined ? 5 : v.stock, weightGrams: v.weightGrams ?? null, kind: v.kind ?? 'physical', imageUrl: null, isActive: true }))
  const { id } = await (createContent as Handler)(ev({ userId: adminId, body: { title: `Thing ${++seq}`, slug: `thing-${seq}`, typeSlug: 'product', status: 'published', product: { optionNames, images: [], variants: vs } } })) as { id: string }
  return { id, variantIds: vs.map(v => v.id) }
}

const quote = (lines: { variantId: string; quantity: number }[]) => (publicShopPost as Handler)(ev({ body: { action: 'quote', lines } })) as Promise<{ lines: { variantId: string; problem: string | null }[]; subtotal: string; shipping: string | null; subtotalMinor: number; shippingMinor: number }>
const checkout = (lines: { variantId: string; quantity: number }[], extra: Record<string, unknown> = {}) => (publicShopPost as Handler)(ev({ body: { action: 'checkout', lines, acceptedDownloadTerms: true, ...extra } })) as Promise<{ url: string; orderId: string }>
const stockOf = async (variantId: string) => (await db().query.productVariants.findFirst({ where: eq(productVariants.id, variantId) }))?.stock
const getOrder = async (id: string) => (await db().query.orders.findFirst({ where: eq(orders.id, id) })) as Order
const linesOf = (orderId: string) => db().query.orderLines.findMany({ where: eq(orderLines.orderId, orderId) })

function paidSession(order: Order, over: Record<string, unknown> = {}) {
  return {
    id: order.stripeSessionId!,
    mode: 'payment',
    payment_status: 'paid',
    payment_intent: `pi_${order.id}`,
    amount_total: order.totalMinor + 250,
    currency: order.currency.toLowerCase(),
    metadata: { nuxflowKind: 'order', siteId: SITE, orderId: order.id },
    total_details: { amount_tax: 250, amount_shipping: order.shippingMinor },
    customer_details: { email: 'Buyer@Example.test', name: 'Bea Buyer' },
    collected_information: { shipping_details: { name: 'Bea Buyer', address: { line1: '1 High St', city: 'Leeds', postal_code: 'LS1 1AA', country: 'GB' } } },
    ...over,
  }
}

const sentTo = (address: string) => mockSend.mock.calls.filter(c => JSON.stringify(c).includes(address))

beforeAll(async () => {
  await initTestDb()
  await seedSite(db(), { id: SITE, domain: 'checkout.localhost' })
  adminId = await seedUser(db(), { email: 'admin@checkout.test' })
  await seedRole(db(), adminId, SITE, 'admin')
  await seedSetting(db(), SITE, 'email.provider', 'resend')
  await seedSetting(db(), SITE, 'email.resend_api_key', 're_test_key')
  await (shopPost as Handler)(ev({ userId: adminId, body: { action: 'settings', enabled: true, config: { shippingCountries: ['GB', 'US'], deliveryOptions: [{ id: 'standard', label: 'Standard delivery', countries: [], rateMinor: 395, perKgMinor: 0, freeOverMinor: 5000 }], stripeTax: true, pricesIncludeTax: true } } }))
})

afterAll(teardownTestDb)

beforeEach(() => {
  mockSend.mockClear()
  stripe.createOrderCheckout.mockReset()
  stripe.refundPayment.mockReset()
  stripe.createOrderCheckout.mockImplementation(async () => ({ id: `cs_${++seq}`, url: `https://checkout.stripe.test/${seq}` }))
  stripe.refundPayment.mockImplementation(async () => ({ id: `re_${++seq}` }))
  stripe.getCheckoutSession.mockReset().mockResolvedValue({ id: 'cs', status: 'open' })
  stripe.expireCheckoutSession.mockReset().mockResolvedValue({})
  stripe.getCheckoutPromotionCodes.mockReset().mockResolvedValue([])
})

describe('the basket', () => {
  it('is priced from the shop, with delivery, and free delivery over the threshold', async () => {
    const { variantIds: [a] } = await product([{ priceMinor: 1200 }])
    const small = await quote([{ variantId: a!, quantity: 2 }])
    expect(small).toMatchObject({ subtotal: '£24.00', shipping: '£3.95', subtotalMinor: 2400, shippingMinor: 395 })
    const big = await quote([{ variantId: a!, quantity: 5 }])
    expect(big).toMatchObject({ subtotalMinor: 6000, shippingMinor: 0, shipping: 'Free' })
  })

  it('says what can\'t be had, line by line', async () => {
    const { variantIds: [few] } = await product([{ stock: 1 }])
    const { variantIds: [gone] } = await product([{ stock: 0 }])
    const { variantIds: [file] } = await product([{ kind: 'digital', stock: null }])
    const result = await quote([{ variantId: few!, quantity: 3 }, { variantId: gone!, quantity: 1 }, { variantId: file!, quantity: 1 }, { variantId: ulid(), quantity: 1 }])
    expect(result.lines.map(l => l.problem)).toEqual(['Only 1 left.', 'Sold out.', 'This download isn\'t ready yet.', 'This isn\'t on sale any more.'])
  })

  it('refuses unpublished or members-only products without leaking their title or stock', async () => {
    const { contentItems } = await import('@nuxflow/db/schema')
    const { id: draftProdId, variantIds: [draftVar] } = await product([{ stock: 5 }])
    await db().update(contentItems).set({ status: 'draft' }).where(and(eq(contentItems.id, draftProdId), eq(contentItems.siteId, SITE)))

    const { id: gatedProdId, variantIds: [gatedVar] } = await product([{ stock: 5 }])
    await db().update(contentItems).set({ visibility: 'members' }).where(and(eq(contentItems.id, gatedProdId), eq(contentItems.siteId, SITE)))

    const res = await quote([{ variantId: draftVar!, quantity: 1 }, { variantId: gatedVar!, quantity: 1 }]) as unknown as {
      lines: Array<{ problem: string | null; title: string; unitMinor: number; productId: string }>
    }
    expect(res.lines.map(l => l.problem)).toEqual(['This isn\'t on sale any more.', 'This isn\'t on sale any more.'])
    expect(res.lines.every(l => l.title === 'This item' && l.unitMinor === 0 && l.productId === '')).toBe(true)
  })
})

describe('checkout', () => {
  it('takes the stock and sends the basket to Stripe, with delivery and tax', async () => {
    const { variantIds: [a] } = await product([{ priceMinor: 1500, stock: 4 }])
    const { url, orderId } = await checkout([{ variantId: a!, quantity: 3 }], { email: 'Me@Example.test' })
    expect(url).toContain('checkout.stripe.test')
    expect(await stockOf(a!)).toBe(1)

    const order = await getOrder(orderId)
    expect(order).toMatchObject({ status: 'pending', email: 'me@example.test', subtotalMinor: 4500, shippingMinor: 395, totalMinor: 4895 })
    expect(Date.parse(order.holdExpiresAt!)).toBeGreaterThan(Date.now() + 30 * 60_000)
    expect(await linesOf(orderId)).toEqual([expect.objectContaining({ kind: 'product', refId: a, quantity: 3, stockTaken: 3, isDigital: false })])

    const args = stripe.createOrderCheckout.mock.calls[0]![0]
    expect(args).toMatchObject({
      currency: 'GBP',
      lines: [{ unitMinor: 1500, quantity: 3 }],
      shipping: { countries: ['GB'], amountMinor: 395 },
      automaticTax: true,
      pricesIncludeTax: true,
      metadata: { nuxflowKind: 'order', siteId: SITE, orderId },
    })
    expect(args.expiresInMinutes).toBeGreaterThanOrEqual(30)
  })

  it('can\'t sell the last one twice', async () => {
    const { variantIds: [a] } = await product([{ stock: 1 }])
    await checkout([{ variantId: a!, quantity: 1 }])
    await expect(checkout([{ variantId: a!, quantity: 1 }])).rejects.toMatchObject({ statusCode: 409 })
    expect(await stockOf(a!)).toBe(0)
    expect(stripe.createOrderCheckout).toHaveBeenCalledTimes(1)
  })

  it('gives the stock back and leaves no order when Stripe can\'t be reached', async () => {
    const { variantIds: [a] } = await product([{ stock: 2 }])
    stripe.createOrderCheckout.mockRejectedValueOnce(new Error('down'))
    await expect(checkout([{ variantId: a!, quantity: 2 }])).rejects.toMatchObject({ statusCode: 502 })
    expect(await stockOf(a!)).toBe(2)
    const left = await db().select().from(orderLines).where(and(eq(orderLines.siteId, SITE), eq(orderLines.refId, a!)))
    expect(left).toHaveLength(0)
  })

  it('lets a second try replace the first, so a visitor isn\'t short of their own stock', async () => {
    const { variantIds: [a] } = await product([{ stock: 1 }])
    const first = await checkout([{ variantId: a!, quantity: 1 }]) as { orderId: string; token: string }
    const second = await checkout([{ variantId: a!, quantity: 1 }], { previous: { orderId: first.orderId, token: first.token } })
    expect(stripe.expireCheckoutSession).toHaveBeenCalledTimes(1)
    expect((await getOrder(first.orderId)).status).toBe('expired')
    expect((await getOrder(second.orderId)).status).toBe('pending')
    expect(await stockOf(a!)).toBe(0)
  })

  it('gives the stock back at once when they come back from Stripe without paying', async () => {
    const { variantIds: [a] } = await product([{ stock: 1 }])
    const first = await checkout([{ variantId: a!, quantity: 1 }]) as { orderId: string; token: string }
    expect(await stockOf(a!)).toBe(0)
    expect((stripe.createOrderCheckout.mock.calls.at(-1)![0] as { cancelUrl: string }).cancelUrl).toMatch(/\/checkout\?back=1$/)

    await expect((publicShopPost as Handler)(ev({ body: { action: 'close', orderId: first.orderId, token: 'f'.repeat(64) } }))).resolves.toEqual({ result: 'nothing' })
    expect(await stockOf(a!)).toBe(0)

    await expect((publicShopPost as Handler)(ev({ body: { action: 'close', orderId: first.orderId, token: first.token } }))).resolves.toEqual({ result: 'closed' })
    expect(stripe.expireCheckoutSession).toHaveBeenCalledTimes(1)
    expect((await getOrder(first.orderId)).status).toBe('expired')
    expect(await stockOf(a!)).toBe(1)
  })

  it('says so, and changes nothing, when the order they came back from was paid after all', async () => {
    const { variantIds: [a] } = await product([{ stock: 2 }])
    const first = await checkout([{ variantId: a!, quantity: 1 }]) as { orderId: string; token: string }
    stripe.getCheckoutSession.mockResolvedValue({ id: 'cs', status: 'complete' })
    await expect((publicShopPost as Handler)(ev({ body: { action: 'close', orderId: first.orderId, token: first.token } }))).resolves.toEqual({ result: 'paid' })
    expect((await getOrder(first.orderId)).status).toBe('pending')
    expect(await stockOf(a!)).toBe(1)
  })

  it('refuses a second order when the first was paid after all', async () => {
    const { variantIds: [a] } = await product([{ stock: 5 }])
    const first = await checkout([{ variantId: a!, quantity: 1 }]) as { orderId: string; token: string }
    stripe.getCheckoutSession.mockResolvedValue({ id: 'cs', status: 'complete' })
    await expect(checkout([{ variantId: a!, quantity: 1 }], { previous: first })).rejects.toMatchObject({ statusCode: 409, data: { code: 'already_paid' } })
    // A made-up token is ignored rather than trusted.
    stripe.getCheckoutSession.mockResolvedValue({ id: 'cs', status: 'open' })
    await checkout([{ variantId: a!, quantity: 1 }], { previous: { orderId: first.orderId, token: 'b'.repeat(64) } })
    expect((await getOrder(first.orderId)).status).toBe('pending')
  })

  it('never tells visitors the exact stock', async () => {
    const { variantIds: [a] } = await product([{ stock: 40 }])
    const result = await quote([{ variantId: a!, quantity: 1 }])
    expect(result.lines[0]).not.toHaveProperty('stock')
  })

  it('needs no address for downloads alone, and never runs them out', async () => {
    const { variantIds: [d] } = await product([{ kind: 'digital', stock: null, priceMinor: 800 }])
    await uploadVariantFile(ev({ userId: adminId }), d!, { name: 'guide.pdf', type: 'application/pdf', data: new TextEncoder().encode('%PDF-1') })
    await checkout([{ variantId: d!, quantity: 1 }])
    expect(stripe.createOrderCheckout.mock.calls[0]![0]).toMatchObject({ shipping: null })
  })

  it('says when a basket is under the smallest card payment, or free, instead of failing at Stripe', async () => {
    const { variantIds: [small] } = await product([{ priceMinor: 20, kind: 'digital', stock: null }])
    await uploadVariantFile(ev({ userId: adminId }), small!, { name: 'tiny.pdf', data: new Uint8Array([1]) })
    const q = await (publicShopPost as Handler)(ev({ body: { action: 'quote', lines: [{ variantId: small!, quantity: 1 }] } })) as { belowMinimum: string | null }
    expect(q.belowMinimum).toContain('£0.30')
    await expect(checkout([{ variantId: small!, quantity: 1 }])).rejects.toMatchObject({ statusCode: 409, data: { code: 'below_minimum' } })
    expect(stripe.createOrderCheckout).not.toHaveBeenCalled()

    // Two of them make enough.
    const q2 = await (publicShopPost as Handler)(ev({ body: { action: 'quote', lines: [{ variantId: small!, quantity: 2 }] } })) as { belowMinimum: string | null }
    expect(q2.belowMinimum).toBeNull()

    // A free item still pays its postage by card (free downloads need no card: see below).
    const { variantIds: [free] } = await product([{ priceMinor: 0 }])
    await checkout([{ variantId: free!, quantity: 1 }])
    expect(stripe.createOrderCheckout).toHaveBeenCalledTimes(1)
  })

  it('turns Stripe\'s own "too small" refusal into the same message', async () => {
    const { variantIds: [v] } = await product([{ priceMinor: 100, stock: 3 }])
    stripe.createOrderCheckout.mockRejectedValueOnce(Object.assign(new Error('Amount must be at least 50 pence'), { code: 'amount_too_small' }))
    await expect(checkout([{ variantId: v!, quantity: 1 }])).rejects.toMatchObject({ statusCode: 409, data: { code: 'below_minimum' } })
    expect(await stockOf(v!)).toBe(3)
  })

  it('asks for the returns policy to be accepted when the shop has one', async () => {
    const { variantIds: [a] } = await product([{}])
    await (shopPost as Handler)(ev({ userId: adminId, body: { action: 'settings', config: { returnsPage: 'returns' } } }))
    await expect(checkout([{ variantId: a!, quantity: 1 }])).rejects.toMatchObject({ statusCode: 422 })
    const { orderId } = await checkout([{ variantId: a!, quantity: 1 }], { acceptedTerms: true })
    expect((await getOrder(orderId)).termsAcceptedAt).toBeTruthy()
    await (shopPost as Handler)(ev({ userId: adminId, body: { action: 'settings', config: { returnsPage: '' } } }))
  })
})

describe('after Stripe', () => {
  async function pending(stock = 3, quantity = 1) {
    const { variantIds: [a] } = await product([{ stock }])
    const { orderId } = await checkout([{ variantId: a!, quantity }])
    return { variantId: a!, order: await getOrder(orderId) }
  }

  it('marks the order paid with the address, once, and sends one receipt', async () => {
    const { order, variantId } = await pending(3, 2)
    await handleOneOffCheckoutCompleted(ev(), paidSession(order))
    const paid = await getOrder(order.id)
    expect(paid).toMatchObject({ status: 'paid', email: 'buyer@example.test', taxMinor: 250, holdExpiresAt: null })
    expect(paid.shippingAddress).toMatchObject({ line1: '1 High St', city: 'Leeds', country: 'GB' })
    expect(sentTo('buyer@example.test')).toHaveLength(1)
    expect(await stockOf(variantId)).toBe(1)

    await handleOneOffCheckoutCompleted(ev(), paidSession(order))
    expect(sentTo('buyer@example.test')).toHaveLength(1)
    expect(await stockOf(variantId)).toBe(1)
  })

  it('gives the stock back when the checkout expires', async () => {
    const { order, variantId } = await pending(3, 2)
    await handleOneOffCheckoutExpired(ev(), paidSession(order))
    expect((await getOrder(order.id)).status).toBe('expired')
    expect(await stockOf(variantId)).toBe(3)
    // A second expiry notice changes nothing.
    await handleOneOffCheckoutExpired(ev(), paidSession(order))
    expect(await stockOf(variantId)).toBe(3)
  })

  it('sweeps up holds whose time has run out, and leaves paid orders alone', async () => {
    const lapsed = await pending(3, 1)
    const paid = await pending(3, 1)
    await handleOneOffCheckoutCompleted(ev(), paidSession(paid.order))
    const past = new Date(Date.now() - 60_000).toISOString()
    await db().update(orders).set({ holdExpiresAt: past }).where(eq(orders.id, lapsed.order.id))
    await db().update(orders).set({ holdExpiresAt: past }).where(eq(orders.id, paid.order.id))

    await sweepShopHolds()
    expect((await getOrder(lapsed.order.id)).status).toBe('expired')
    expect(await stockOf(lapsed.variantId)).toBe(3)
    expect((await getOrder(paid.order.id)).status).toBe('paid')
    expect(await stockOf(paid.variantId)).toBe(2)
  })

  it('takes the stock again for a payment that lands after it went back', async () => {
    const { order, variantId } = await pending(3, 1)
    await handleOneOffCheckoutExpired(ev(), paidSession(order))
    await handleOneOffCheckoutCompleted(ev(), paidSession(order))
    expect((await getOrder(order.id)).status).toBe('paid')
    expect(await stockOf(variantId)).toBe(2)
    expect(stripe.refundPayment).not.toHaveBeenCalled()
  })

  it('refunds a late payment when it has sold out meanwhile, and says so', async () => {
    const { order, variantId } = await pending(1, 1)
    await handleOneOffCheckoutExpired(ev(), paidSession(order))
    await checkout([{ variantId, quantity: 1 }])
    await handleOneOffCheckoutCompleted(ev(), paidSession(order))
    expect(stripe.refundPayment).toHaveBeenCalledWith(expect.objectContaining({ paymentIntentId: `pi_${order.id}`, idempotencyKey: `order-nostock-${order.id}` }))
    expect((await getOrder(order.id)).status).toBe('refunded')
    expect(await stockOf(variantId)).toBe(0)
    const subjects = sentTo('buyer@example.test').map(c => (c[1] as { subject: string }).subject)
    expect(subjects.at(-1)).toContain('couldn\'t be completed')
  })

  it('never gives back stock a payment has already claimed', async () => {
    const { order, variantId } = await pending(3, 1)
    // The sweep marks it expired, then the payment lands before the stock is let go.
    await db().update(orders).set({ status: 'expired' }).where(eq(orders.id, order.id))
    await handleOneOffCheckoutCompleted(ev(), paidSession(order))
    await releaseOrderStock(db(), SITE, order.id)
    expect((await getOrder(order.id)).status).toBe('paid')
    expect(await stockOf(variantId)).toBe(2)
  })

  it('follows a refund made in Stripe\'s dashboard', async () => {
    const { order } = await pending(3, 1)
    await handleOneOffCheckoutCompleted(ev(), paidSession(order))
    const paid = await getOrder(order.id)
    await handleChargeRefunded(ev(), { payment_intent: paid.stripePaymentIntentId, amount: paid.totalMinor, amount_refunded: paid.totalMinor, currency: 'gbp' })
    expect((await getOrder(order.id)).status).toBe('refunded')
  })
})

describe('the customer\'s own order and downloads', () => {
  async function paidDownload() {
    const { variantIds: [d] } = await product([{ kind: 'digital', stock: null, priceMinor: 900 }])
    await uploadVariantFile(ev({ userId: adminId }), d!, { name: 'Pattern book.pdf', type: 'application/pdf', data: new TextEncoder().encode('%PDF-pattern') })
    const { orderId } = await checkout([{ variantId: d!, quantity: 1 }])
    await handleOneOffCheckoutCompleted(ev(), paidSession(await getOrder(orderId), { collected_information: null }))
    const [line] = await linesOf(orderId)
    return { orderId, lineId: line!.id }
  }

  it('shows the order only with its signed link, with a download once paid', async () => {
    const { orderId } = await paidDownload()
    await expect((publicShopGet as Handler)(ev({ query: { order: orderId, token: 'f'.repeat(64) } }))).rejects.toMatchObject({ statusCode: 404 })
    const { order } = await (publicShopGet as Handler)(ev({ query: { order: orderId, token: await orderToken(SITE, orderId) } })) as { order: { status: string; lines: { download: { url: string; left: number; available: boolean } | null }[] } }
    expect(order.status).toBe('paid')
    expect(order.lines[0]!.download).toMatchObject({ left: 5, available: true })
    expect(order.lines[0]!.download!.url).toContain('/_nuxflow/download/')
  })

  it('lists the customer\'s paid orders on their emailed "my orders" page, and no one else\'s', async () => {
    const { orderId } = await paidDownload()
    const { variantIds: [unpaid] } = await product([{ stock: 5 }])
    await checkout([{ variantId: unpaid!, quantity: 1 }])
    const mine = await customerOrderList(ev(), 'BUYER@example.test')
    const listed = mine.find(o => o.id === orderId)
    expect(listed).toMatchObject({ status: 'paid', total: '£11.50' })
    expect(listed!.url).toContain(await orderToken(SITE, orderId))
    expect(mine.every(o => o.status !== ('pending' as string))).toBe(true)
    expect(await customerOrderList(ev(), 'someone-else@example.test')).toEqual([])
    expect((await listBookingsFor(ev(), 'buyer@example.test')).orders.map(o => o.id)).toContain(orderId)
  })

  it('serves the file a limited number of times', async () => {
    const { lineId } = await paidDownload()
    const token = await downloadToken(SITE, lineId)
    const res = await serveDownload(ev(), lineId, token)
    expect(res.headers.get('Content-Disposition')).toContain('attachment')
    expect(await res.text()).toBe('%PDF-pattern')
    await db().update(orderLines).set({ downloads: 5 }).where(eq(orderLines.id, lineId))
    await expect(serveDownload(ev(), lineId, token)).rejects.toMatchObject({ statusCode: 410 })
    await expect(serveDownload(ev(), lineId, 'a'.repeat(64))).rejects.toMatchObject({ statusCode: 404 })
  })

  it('stops working once the order is refunded', async () => {
    const { orderId, lineId } = await paidDownload()
    await (ordersPost as Handler)(ev({ userId: adminId, body: { action: 'refund', id: orderId } }))
    await expect(serveDownload(ev(), lineId, await downloadToken(SITE, lineId))).rejects.toMatchObject({ statusCode: 410 })
  })

  it('won\'t delete a product, a variant or its file while a customer can still download it', async () => {
    const { orderId } = await paidDownload()
    const [line] = await linesOf(orderId)
    const productId = line!.productId!
    const variantId = line!.refId!

    await expect((deleteContent as Handler)(ev({ userId: adminId, params: { id: productId }, method: 'DELETE' })))
      .rejects.toMatchObject({ statusCode: 409, data: { code: 'active_downloads' } })
    await expect((shopPost as Handler)(ev({ userId: adminId, body: { action: 'remove-file', variantId } })))
      .rejects.toMatchObject({ statusCode: 409 })
    const replacement = { id: ulid(), sku: null, options: [], priceMinor: 900, compareAtMinor: null, stock: null, weightGrams: null, kind: 'digital', imageUrl: null, isActive: true }
    await expect((patchContent as Handler)(ev({ userId: adminId, params: { id: productId }, method: 'PATCH', body: { product: { optionNames: [], images: [], variants: [replacement] } } })))
      .rejects.toMatchObject({ statusCode: 409 })
    // Still there for the customer.
    expect(await db().query.productVariants.findFirst({ where: eq(productVariants.id, variantId) })).toMatchObject({ fileName: 'Pattern book.pdf' })

    // Once the download period is over, it can go.
    await db().update(orders).set({ paidAt: new Date(Date.now() - 31 * 86_400_000).toISOString() }).where(eq(orders.id, orderId))
    // The first delete moves it to the Trash (its files stay, it can be restored); the second deletes it for good.
    await (deleteContent as Handler)(ev({ userId: adminId, params: { id: productId }, method: 'DELETE' }))
    expect(await db().query.productVariants.findFirst({ where: eq(productVariants.id, variantId) })).toBeDefined()
    await (deleteContent as Handler)(ev({ userId: adminId, params: { id: productId }, method: 'DELETE' }))
    expect(await db().query.productVariants.findFirst({ where: eq(productVariants.id, variantId) })).toBeUndefined()
  })

  it('lets a download go once its customers have used every download, or were refunded', async () => {
    const used = await paidDownload()
    await db().update(orderLines).set({ downloads: 5 }).where(eq(orderLines.id, used.lineId))
    const [usedLine] = await linesOf(used.orderId)
    await (shopPost as Handler)(ev({ userId: adminId, body: { action: 'remove-file', variantId: usedLine!.refId! } }))

    const refunded = await paidDownload()
    await (ordersPost as Handler)(ev({ userId: adminId, body: { action: 'refund', id: refunded.orderId } }))
    const [refundedLine] = await linesOf(refunded.orderId)
    await (deleteContent as Handler)(ev({ userId: adminId, params: { id: refundedLine!.productId! }, method: 'DELETE' }))
  })

  it('keeps files out of the public part of the bucket, and replaces the old one', async () => {
    const { variantIds: [d] } = await product([{ kind: 'digital', stock: null }])
    await uploadVariantFile(ev({ userId: adminId }), d!, { name: 'one.zip', data: new Uint8Array([1]) })
    const first = (await db().query.productVariants.findFirst({ where: eq(productVariants.id, d!) }))!.fileKey!
    expect(first.startsWith(`_private/${SITE}/shop/${d}/`)).toBe(true)
    await uploadVariantFile(ev({ userId: adminId }), d!, { name: 'two.zip', data: new Uint8Array([2, 2]) })
    expect(files.has(first)).toBe(false)
    expect(await db().query.productVariants.findFirst({ where: eq(productVariants.id, d!) })).toMatchObject({ fileName: 'two.zip', fileSize: 2 })
  })
})

describe('click and collect', () => {
  const settings = (config: Record<string, unknown>) => (shopPost as Handler)(ev({ userId: adminId, body: { action: 'settings', config } }))
  type CollectQuote = { collection: { label: string; days: Array<{ date: string; times: string[] }> } | null; cannotShip: boolean; canDeliver: boolean }

  afterAll(async () => {
    await settings({ collectionEnabled: false, shippingCountries: ['GB', 'US'] })
  })

  it('offers collection only when it\'s on, with the days to choose from', async () => {
    const { variantIds: [a] } = await product([{ priceMinor: 900 }])
    expect((await quote([{ variantId: a!, quantity: 1 }]) as unknown as CollectQuote).collection).toBeNull()

    await settings({ collectionEnabled: true, collectionLabel: 'Collect from the bakery', collectionInstructions: '1 Mill Lane, side door', collectionLeadMinutes: 0, collectionDays: 2 })
    const q = await quote([{ variantId: a!, quantity: 1 }]) as unknown as CollectQuote
    expect(q.collection!.label).toBe('Collect from the bakery')
    // No opening hours set: whole days, today and the next two.
    expect(q.collection!.days).toHaveLength(3)
    expect(q.collection!.days[0]!.times).toEqual([])
  })

  it('collects free of delivery, asks Stripe for no address, and keeps the time on the order', async () => {
    const { variantIds: [a] } = await product([{ priceMinor: 900 }])
    const q = await quote([{ variantId: a!, quantity: 1 }]) as unknown as CollectQuote
    const day = q.collection!.days[1]!.date
    const { orderId } = await checkout([{ variantId: a!, quantity: 1 }], { fulfilment: 'collect', collectAt: day })
    expect(await getOrder(orderId)).toMatchObject({ fulfilment: 'collect', collectAt: day, shippingMinor: 0, totalMinor: 900 })
    expect(stripe.createOrderCheckout.mock.calls[0]![0]).toMatchObject({ shipping: null })
  })

  it('refuses a time that isn\'t on offer', async () => {
    const { variantIds: [a] } = await product([{ priceMinor: 900 }])
    await expect(checkout([{ variantId: a!, quantity: 1 }], { fulfilment: 'collect', collectAt: '2001-01-01' })).rejects.toMatchObject({ statusCode: 409 })
    await expect(checkout([{ variantId: a!, quantity: 1 }], { fulfilment: 'collect' })).rejects.toMatchObject({ statusCode: 409 })
  })

  it('lets a shop that doesn\'t post sell for collection only', async () => {
    await settings({ shippingCountries: [] })
    const { variantIds: [a] } = await product([{ priceMinor: 900 }])
    const q = await quote([{ variantId: a!, quantity: 1 }]) as unknown as CollectQuote
    expect(q).toMatchObject({ cannotShip: false, canDeliver: false })
    await expect(checkout([{ variantId: a!, quantity: 1 }])).rejects.toMatchObject({ statusCode: 409 })
    const { orderId } = await checkout([{ variantId: a!, quantity: 1 }], { fulfilment: 'collect', collectAt: q.collection!.days[0]!.date })
    expect((await getOrder(orderId)).fulfilment).toBe('collect')
  })

  it('refuses collection once it\'s switched off', async () => {
    await settings({ collectionEnabled: false, shippingCountries: ['GB'] })
    const { variantIds: [a] } = await product([{ priceMinor: 900 }])
    const today = new Date().toISOString().slice(0, 10)
    await expect(checkout([{ variantId: a!, quantity: 1 }], { fulfilment: 'collect', collectAt: today })).rejects.toMatchObject({ statusCode: 409 })
  })
})

describe('audit fixes', () => {
  it('never shows a download as out of stock, whatever stock number it kept from being posted goods', async () => {
    const { id, variantIds: [d] } = await product([{ kind: 'digital', stock: 0 }])
    const { products } = await (publicShopGet as Handler)(ev({ query: {} })) as { products: { id: string; available: boolean }[] }
    expect(products.find(p => p.id === id)).toMatchObject({ available: true })
    const { variants } = await (publicShopGet as Handler)(ev({ query: { product: id } })) as { variants: { id: string; state: string }[] }
    expect(variants.find(v => v.id === d)).toMatchObject({ state: 'in_stock' })
  })

  it('totals each customer per currency rather than adding pence to cents', async () => {
    const email = 'two-currencies@example.test'
    for (const currency of ['GBP', 'USD']) {
      await createOrder(db(), SITE, { email, currency, lines: [{ kind: 'product', name: 'Thing', quantity: 1, unitMinor: 1000 }], status: 'paid', totalMinor: 1000 })
    }
    const { customers } = await (ordersGet as Handler)(ev({ userId: adminId, query: { view: 'customers', search: 'two-currencies' } })) as { customers: { email: string; currency: string; totalMinor: number }[] }
    expect(customers.map(c => [c.email, c.currency, c.totalMinor]).sort()).toEqual([[email, 'GBP', 1000], [email, 'USD', 1000]])
  })
})

describe('discount codes and phone numbers', () => {
  const settings = (config: Record<string, unknown>) => (shopPost as Handler)(ev({ userId: adminId, body: { action: 'settings', config } }))
  afterAll(() => settings({ discountCodes: false, askPhone: false }))

  it('leaves both off until the shop owner turns them on', async () => {
    const { variantIds: [v] } = await product([{ priceMinor: 2000 }])
    await checkout([{ variantId: v!, quantity: 1 }])
    expect(stripe.createOrderCheckout.mock.calls[0]![0]).toMatchObject({ allowPromotionCodes: false, collectPhone: false })
    const q = await (publicShopPost as Handler)(ev({ body: { action: 'quote', lines: [{ variantId: v!, quantity: 1 }] } })) as { discountCodes: boolean }
    expect(q.discountCodes).toBe(false)
  })

  it('lets customers type a code and asks for a phone number, then keeps both on the order and the receipt', async () => {
    await settings({ discountCodes: true, askPhone: true })
    const { variantIds: [v] } = await product([{ priceMinor: 2000, stock: 4 }])
    const q = await (publicShopPost as Handler)(ev({ body: { action: 'quote', lines: [{ variantId: v!, quantity: 1 }] } })) as { discountCodes: boolean }
    expect(q.discountCodes).toBe(true)
    const { orderId } = await checkout([{ variantId: v!, quantity: 1 }])
    expect(stripe.createOrderCheckout.mock.calls[0]![0]).toMatchObject({ allowPromotionCodes: true, collectPhone: true })

    stripe.getCheckoutPromotionCodes.mockResolvedValue(['SUMMER10'])
    const order = await getOrder(orderId)
    await handleOneOffCheckoutCompleted(ev(), paidSession(order, {
      amount_total: 1800 + order.shippingMinor,
      total_details: { amount_tax: 0, amount_shipping: order.shippingMinor, amount_discount: 200 },
      customer_details: { email: 'saver@example.test', name: 'Sam Saver', phone: '+44 7700 900123' },
    }))
    const paid = await getOrder(orderId)
    expect(paid).toMatchObject({ status: 'paid', discountMinor: 200, discountCode: 'SUMMER10', phone: '+44 7700 900123' })
    expect(JSON.stringify(sentTo('saver@example.test'))).toContain('Discount (SUMMER10)')

    const { order: view } = await (publicShopGet as Handler)(ev({ query: { order: orderId, token: await orderToken(SITE, orderId) } })) as { order: { discount: { label: string; amount: string } | null } }
    expect(view.discount).toEqual({ label: 'Discount (SUMMER10)', amount: '−£2.00' })
  })

  it('keeps the order even when the code can\'t be read back from Stripe', async () => {
    const { variantIds: [v] } = await product([{ priceMinor: 2000 }])
    const { orderId } = await checkout([{ variantId: v!, quantity: 1 }])
    stripe.getCheckoutPromotionCodes.mockRejectedValue(new Error('Stripe is down'))
    const order = await getOrder(orderId)
    await handleOneOffCheckoutCompleted(ev(), paidSession(order, { total_details: { amount_tax: 0, amount_shipping: order.shippingMinor, amount_discount: 500 } }))
    expect(await getOrder(orderId)).toMatchObject({ status: 'paid', discountMinor: 500, discountCode: null })
  })

  it('completes a 100%-off order, where Stripe takes no payment', async () => {
    const { variantIds: [v] } = await product([{ priceMinor: 2000, stock: 2 }])
    const { orderId } = await checkout([{ variantId: v!, quantity: 1 }])
    const order = await getOrder(orderId)
    await handleOneOffCheckoutCompleted(ev(), paidSession(order, {
      payment_status: 'no_payment_required',
      payment_intent: null,
      amount_total: 0,
      total_details: { amount_tax: 0, amount_shipping: 0, amount_discount: order.totalMinor },
      customer_details: { email: 'lucky@example.test', name: 'Lucky' },
    }))
    expect(await getOrder(orderId)).toMatchObject({ status: 'paid', totalMinor: 0, stripePaymentIntentId: null })
    expect(await stockOf(v!)).toBe(1)
    expect(sentTo('lucky@example.test')).toHaveLength(1)
  })
})

describe('download consent', () => {
  async function download(priceMinor = 900) {
    const { variantIds: [d] } = await product([{ kind: 'digital', stock: null, priceMinor }])
    await uploadVariantFile(ev({ userId: adminId }), d!, { name: 'zine.pdf', data: new Uint8Array([1]) })
    return d!
  }

  it('asks a download buyer to tick the box, and won\'t take the order without it', async () => {
    const d = await download()
    const q = await (publicShopPost as Handler)(ev({ body: { action: 'quote', lines: [{ variantId: d, quantity: 1 }] } })) as { downloadConsent: boolean }
    expect(q.downloadConsent).toBe(true)
    await expect(checkout([{ variantId: d, quantity: 1 }], { acceptedDownloadTerms: false })).rejects.toMatchObject({ statusCode: 422 })
    expect(stripe.createOrderCheckout).not.toHaveBeenCalled()
  })

  it('records when they ticked it, and confirms it in the receipt', async () => {
    const d = await download()
    const { orderId } = await checkout([{ variantId: d, quantity: 1 }])
    expect((await getOrder(orderId)).downloadConsentAt).toBeTruthy()
    await handleOneOffCheckoutCompleted(ev(), paidSession(await getOrder(orderId), { collected_information: null, customer_details: { email: 'reader@example.test', name: 'Reader' } }))
    expect(JSON.stringify(sentTo('reader@example.test'))).toContain('I lose my right to cancel')
  })

  it('doesn\'t ask when nothing is a download', async () => {
    const { variantIds: [v] } = await product([{ priceMinor: 2000 }])
    const q = await (publicShopPost as Handler)(ev({ body: { action: 'quote', lines: [{ variantId: v!, quantity: 1 }] } })) as { downloadConsent: boolean }
    expect(q.downloadConsent).toBe(false)
    const { orderId } = await checkout([{ variantId: v!, quantity: 1 }], { acceptedDownloadTerms: false })
    expect((await getOrder(orderId)).downloadConsentAt).toBeNull()
  })

  it('can be switched off by a shop that doesn\'t sell to the UK or EU', async () => {
    await (shopPost as Handler)(ev({ userId: adminId, body: { action: 'settings', config: { downloadConsent: false } } }))
    try {
      const d = await download()
      const { orderId } = await checkout([{ variantId: d, quantity: 1 }], { acceptedDownloadTerms: false })
      expect((await getOrder(orderId)).downloadConsentAt).toBeNull()
    }
    finally {
      await (shopPost as Handler)(ev({ userId: adminId, body: { action: 'settings', config: { downloadConsent: true } } }))
    }
  })
})

describe('who sold it, on the receipt', () => {
  const settings = (config: Record<string, unknown>) => (shopPost as Handler)(ev({ userId: adminId, body: { action: 'settings', config } }))
  afterAll(() => settings({ receiptName: '', receiptAddress: '', vatNumber: '', companyNumber: '', returnsPage: '' }))

  async function paidOrder(email: string) {
    const { variantIds: [v] } = await product([{ priceMinor: 2000 }])
    const { orderId } = await checkout([{ variantId: v!, quantity: 1 }], { acceptedTerms: true })
    await handleOneOffCheckoutCompleted(ev(), paidSession(await getOrder(orderId), { total_details: { amount_tax: 0, amount_shipping: 395 }, customer_details: { email, name: 'Ria' } }))
    return orderId
  }

  it('names the seller, their address, VAT and company numbers, and links the returns policy', async () => {
    await settings({ receiptName: 'Hollow Oak Ltd', receiptAddress: '1 High Street\nLeeds\nLS1 1AA', vatNumber: 'GB 123 4567 89', companyNumber: '01234567', returnsPage: 'returns' })
    const orderId = await paidOrder('ria@example.test')
    const receipt = JSON.stringify(sentTo('ria@example.test'))
    expect(receipt).toContain('Sold by: Hollow Oak Ltd, 1 High Street, Leeds, LS1 1AA')
    expect(receipt).toContain('VAT number: GB 123 4567 89. Prices include VAT.')
    expect(receipt).toContain('Company number: 01234567')
    expect(receipt).toContain('Returns and cancellations: http')
    expect(receipt).toContain('/returns')
    expect(receipt).toContain('Order date: ')

    const { order } = await (publicShopGet as Handler)(ev({ query: { order: orderId, token: await orderToken(SITE, orderId) } })) as { order: { seller: Record<string, unknown> } }
    expect(order.seller).toMatchObject({ name: 'Hollow Oak Ltd', address: '1 High Street, Leeds, LS1 1AA', vatNumber: 'GB 123 4567 89', companyNumber: '01234567' })
  })

  it('falls back to Settings → Business, with its email and phone', async () => {
    await settings({ receiptName: '', receiptAddress: '', vatNumber: '', companyNumber: '', returnsPage: '' })
    await seedSetting(db(), SITE, 'business.profile', { kind: 'Store', name: 'Hollow Oak', street: '2 Mill Lane', locality: 'York', postcode: 'YO1 2AB', country: 'GB', email: 'hello@hollowoak.test', phone: '01234 567890', hours: {}, exceptions: [] })
    await paidOrder('sol@example.test')
    const receipt = JSON.stringify(sentTo('sol@example.test'))
    expect(receipt).toContain('Sold by: Hollow Oak, 2 Mill Lane, York, YO1 2AB, GB')
    expect(receipt).toContain('Questions about your order: hello@hollowoak.test · 01234 567890')
    expect(receipt).not.toContain('VAT number')
  })

  it('refuses a VAT number with odd characters', async () => {
    await expect(settings({ vatNumber: '<script>' })).rejects.toMatchObject({ statusCode: 422 })
  })
})

describe('the product list: pages, sorting and search', () => {
  type Page = { products: { title: string; price: string }[]; total: number; page: number; perPage: number }
  const list = (query: Record<string, string>) => (publicShopGet as Handler)(ev({ query })) as Promise<Page>
  const amount = (label: string) => Number(label.replace(/[^0-9.]/g, ''))

  it('pages through every product with the total', async () => {
    await product([{ priceMinor: 100 }])
    await product([{ priceMinor: 200 }])
    const first = await list({ limit: '2', page: '1' })
    const second = await list({ limit: '2', page: '2' })
    expect(first.products).toHaveLength(2)
    expect(first.total).toBeGreaterThanOrEqual(2)
    expect(second.page).toBe(2)
    expect(second.products.map(p => p.title)).not.toContain(first.products[0]!.title)
  })

  it('sorts by price both ways', async () => {
    const up = await list({ limit: '48', sort: 'price-asc' })
    const prices = up.products.map(p => amount(p.price))
    expect(prices).toEqual([...prices].sort((a, b) => a - b))
    const down = await list({ limit: '48', sort: 'price-desc' })
    const prices2 = down.products.map(p => amount(p.price))
    expect(prices2).toEqual([...prices2].sort((a, b) => b - a))
  })

  it('finds products by name', async () => {
    const { id } = await product([{ priceMinor: 4200 }])
    await (patchContent as Handler)(ev({ userId: adminId, params: { id }, body: { title: 'Wildflower honey jar', expectedVersion: 1 } }))
    const found = await list({ search: 'wildflower honey' })
    expect(found.products.map(p => p.title)).toEqual(['Wildflower honey jar'])
    expect(found.total).toBe(1)
    expect((await list({ search: 'no-such-thing-at-all' })).total).toBe(0)
  })
})

describe('restocking on refund', () => {
  async function paidOrder(stock: number, quantity: number) {
    const { variantIds: [v] } = await product([{ priceMinor: 2000, stock }])
    const { orderId } = await checkout([{ variantId: v!, quantity }])
    await handleOneOffCheckoutCompleted(ev(), paidSession(await getOrder(orderId)))
    return { orderId, variantId: v! }
  }
  const refund = (body: Record<string, unknown>) => (ordersPost as Handler)(ev({ userId: adminId, body: { action: 'refund', ...body } })) as Promise<{ order: { restocked: number } }>

  it('puts the goods back in stock on a full refund when asked, once', async () => {
    const { orderId, variantId } = await paidOrder(5, 2)
    expect(await stockOf(variantId)).toBe(3)
    const { order } = await refund({ id: orderId, restock: true })
    expect(order.restocked).toBe(2)
    expect(await stockOf(variantId)).toBe(5)
    expect((await linesOf(orderId))[0]!.stockTaken).toBe(0)
  })

  it("leaves stock alone without the tick, or on a part refund", async () => {
    const kept = await paidOrder(5, 1)
    await refund({ id: kept.orderId })
    expect(await stockOf(kept.variantId)).toBe(4)

    const part = await paidOrder(5, 1)
    const { order } = await refund({ id: part.orderId, amountMinor: 100, restock: true })
    expect(order.restocked).toBe(0)
    expect(await stockOf(part.variantId)).toBe(4)
  })
})

describe('marking orders as sent', () => {
  const post = (body: Record<string, unknown>) => (ordersPost as Handler)(ev({ userId: adminId, body }))
  const toSend = async () => ((await (ordersGet as Handler)(ev({ userId: adminId, query: { filter: 'to-send' } }))) as { orders: { id: string }[] }).orders.map(o => o.id)

  async function paidOrder(email: string, variants: Parameters<typeof product>[0] = [{ priceMinor: 2000 }]) {
    const { variantIds: [v] } = await product(variants)
    if (variants[0]?.kind === 'digital') await uploadVariantFile(ev({ userId: adminId }), v!, { name: 'zine.pdf', data: new Uint8Array([1]) })
    const { orderId } = await checkout([{ variantId: v!, quantity: 1 }])
    await handleOneOffCheckoutCompleted(ev(), paidSession(await getOrder(orderId), { customer_details: { email, name: 'Tam' } }))
    mockSend.mockClear()
    return orderId
  }

  it('lists paid orders with something to post until they are marked sent', async () => {
    const posted = await paidOrder('tam@example.test')
    const download = await paidOrder('dee@example.test', [{ priceMinor: 500, kind: 'digital', stock: null }])
    expect(await toSend()).toContain(posted)
    expect(await toSend()).not.toContain(download)

    await post({ action: 'mark-sent', id: posted, trackingNumber: 'AB123456789GB', trackingUrl: 'https://track.example.test/AB123', notify: false })
    expect(await toSend()).not.toContain(posted)
    expect(sentTo('tam@example.test')).toHaveLength(0)
    expect(await getOrder(posted)).toMatchObject({ trackingNumber: 'AB123456789GB', trackingUrl: 'https://track.example.test/AB123' })

    await post({ action: 'unmark-sent', id: posted })
    expect(await getOrder(posted)).toMatchObject({ fulfilledAt: null, trackingNumber: null, trackingUrl: null })
    expect(await toSend()).toContain(posted)
  })

  it('tells the customer it is on its way, with the tracking, on their order page too', async () => {
    const orderId = await paidOrder('ola@example.test')
    const result = await post({ action: 'mark-sent', id: orderId, trackingNumber: 'RM42', trackingUrl: 'https://track.example.test/RM42', notify: true }) as { emailed: boolean }
    expect(result.emailed).toBe(true)
    const email = JSON.stringify(sentTo('ola@example.test'))
    expect(email).toContain('is on its way')
    expect(email).toContain('Tracking number: RM42')
    expect(email).toContain('https://track.example.test/RM42')

    const { order } = await (publicShopGet as Handler)(ev({ query: { order: orderId, token: await orderToken(SITE, orderId) } })) as { order: { fulfilled: Record<string, unknown> } }
    expect(order.fulfilled).toMatchObject({ kind: 'sent', trackingNumber: 'RM42', trackingUrl: 'https://track.example.test/RM42' })
  })

  it('refuses a tracking link that isn\'t https, and orders with nothing to post', async () => {
    const orderId = await paidOrder('pip@example.test')
    await expect(post({ action: 'mark-sent', id: orderId, trackingUrl: 'javascript:alert(1)' })).rejects.toMatchObject({ statusCode: 422 })
    await expect(post({ action: 'mark-sent', id: orderId, trackingUrl: 'http://track.example.test/1' })).rejects.toMatchObject({ statusCode: 422 })
    const download = await paidOrder('kit@example.test', [{ priceMinor: 500, kind: 'digital', stock: null }])
    await expect(post({ action: 'mark-sent', id: download })).rejects.toMatchObject({ statusCode: 409 })
  })

  it('refuses an order that isn\'t paid', async () => {
    const { variantIds: [v] } = await product([{ priceMinor: 2000 }])
    const { orderId } = await checkout([{ variantId: v!, quantity: 1 }])
    await expect(post({ action: 'mark-sent', id: orderId })).rejects.toMatchObject({ statusCode: 409 })
  })
})

describe('a note from the customer', () => {
  const settings = (config: Record<string, unknown>) => (shopPost as Handler)(ev({ userId: adminId, body: { action: 'settings', config } }))
  afterAll(() => settings({ askNote: false }))

  it('adds an optional note box to Stripe only when the shop asks', async () => {
    const { variantIds: [v] } = await product([{ priceMinor: 2000 }])
    await checkout([{ variantId: v!, quantity: 1 }])
    expect(stripe.createOrderCheckout.mock.calls.at(-1)![0]).toMatchObject({ noteLabel: undefined })
    await settings({ askNote: true, noteLabel: 'Gift message' })
    await checkout([{ variantId: v!, quantity: 1 }])
    expect(stripe.createOrderCheckout.mock.calls.at(-1)![0]).toMatchObject({ noteLabel: 'Gift message' })
  })

  it('keeps the note on the order, the receipt and the customer page', async () => {
    await settings({ askNote: true })
    const { variantIds: [v] } = await product([{ priceMinor: 2000 }])
    const { orderId } = await checkout([{ variantId: v!, quantity: 1 }])
    await handleOneOffCheckoutCompleted(ev(), paidSession(await getOrder(orderId), {
      customer_details: { email: 'noa@example.test', name: 'Noa' },
      custom_fields: [{ key: 'note', text: { value: '  Happy birthday, Gran!  ' } }],
    }))
    expect((await getOrder(orderId)).customerNote).toBe('Happy birthday, Gran!')
    expect(JSON.stringify(sentTo('noa@example.test'))).toContain('Your note: Happy birthday, Gran!')
    const { order } = await (publicShopGet as Handler)(ev({ query: { order: orderId, token: await orderToken(SITE, orderId) } })) as { order: { note: string | null } }
    expect(order.note).toBe('Happy birthday, Gran!')
  })

  it('refuses a label longer than Stripe allows', async () => {
    await expect(settings({ noteLabel: 'x'.repeat(51) })).rejects.toMatchObject({ statusCode: 422 })
  })
})

describe('low stock and the CSV export', () => {
  const lowStockNotes = () => db().select().from(notifications).where(and(eq(notifications.type, 'shop.low_stock'), eq(notifications.userId, adminId)))

  async function buy(variantId: string, quantity: number, email = 'lowe@example.test') {
    const { orderId } = await checkout([{ variantId, quantity }])
    await handleOneOffCheckoutCompleted(ev(), paidSession(await getOrder(orderId), { customer_details: { email, name: 'Lowe' } }))
    return orderId
  }

  it('tells admins once when an order takes a product to the low-stock level, and when it sells out', async () => {
    const before = (await lowStockNotes()).length
    const { variantIds: [v] } = await product([{ priceMinor: 1500, stock: 6 }])
    await buy(v!, 2)
    expect(await lowStockNotes()).toHaveLength(before)
    await buy(v!, 1)
    await vi.waitFor(async () => expect(await lowStockNotes()).toHaveLength(before + 1))
    expect((await lowStockNotes()).at(-1)!.title).toMatch(/is running low/)
    await buy(v!, 1)
    expect(await lowStockNotes()).toHaveLength(before + 1)
    await buy(v!, 2)
    await vi.waitFor(async () => expect(await lowStockNotes()).toHaveLength(before + 2))
    expect((await lowStockNotes()).at(-1)!.title).toMatch(/has sold out/)
  })

  it('exports the orders the list shows as a CSV, with amounts as decimals', async () => {
    const { variantIds: [v] } = await product([{ priceMinor: 1250, stock: 10 }])
    const orderId = await buy(v!, 2, 'csv-buyer@example.test')
    const csv = await (ordersGet as Handler)(ev({ userId: adminId, query: { format: 'csv', search: 'csv-buyer' } })) as string
    const [header, row, ...rest] = csv.trim().split('\r\n')
    expect(rest).toHaveLength(0)
    expect(header).toContain('order,status,paid_at')
    const order = await getOrder(orderId)
    expect(row).toContain(`"${order.number}","paid"`)
    expect(row).toContain('"2 x Thing')
    expect(row).toContain('"25.00"')
    expect(row).toContain('"1 High St"')
  })

  it('neutralises spreadsheet formulas in what customers typed', async () => {
    const { variantIds: [v] } = await product([{ priceMinor: 1250, stock: 10 }])
    const { orderId } = await checkout([{ variantId: v!, quantity: 1 }])
    await handleOneOffCheckoutCompleted(ev(), paidSession(await getOrder(orderId), { customer_details: { email: 'formula@example.test', name: '=HYPERLINK("x")' } }))
    const csv = await (ordersGet as Handler)(ev({ userId: adminId, query: { format: 'csv', search: 'formula@' } })) as string
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
  })
})

describe('free downloads', () => {
  async function freeDownload() {
    const { variantIds: [d] } = await product([{ priceMinor: 0, kind: 'digital', stock: null }])
    await uploadVariantFile(ev({ userId: adminId }), d!, { name: 'Starter guide.pdf', data: new Uint8Array([1]) })
    return d!
  }

  it('says a basket of free downloads needs no card, even without Stripe', async () => {
    const d = await freeDownload()
    const q = await quote([{ variantId: d, quantity: 1 }]) as unknown as { free: boolean; belowMinimum: string | null; downloadConsent: boolean }
    expect(q).toMatchObject({ free: true, belowMinimum: null, downloadConsent: false })
  })

  it('needs an email address, then completes at once and emails the download link', async () => {
    const d = await freeDownload()
    await expect(checkout([{ variantId: d, quantity: 1 }])).rejects.toMatchObject({ statusCode: 422 })
    const { url, orderId } = await checkout([{ variantId: d, quantity: 1 }], { email: 'Lead@Example.test', acceptedDownloadTerms: false })
    expect(stripe.createOrderCheckout).not.toHaveBeenCalled()
    expect(url).toContain('/checkout/thanks?order=')
    expect(await getOrder(orderId)).toMatchObject({ status: 'paid', provider: 'free', totalMinor: 0, email: 'lead@example.test' })
    const email = JSON.stringify(sentTo('lead@example.test'))
    expect(email).toContain('with your download below')
    expect(email).toContain('Total: free')

    const { order } = await (publicShopGet as Handler)(ev({ query: { order: orderId, token: await orderToken(SITE, orderId) } })) as { order: { lines: { download: { url: string } | null }[] } }
    expect(order.lines[0]!.download?.url).toContain('/_nuxflow/download/')
  })

  it('still goes through Stripe when anything in the basket costs money', async () => {
    const d = await freeDownload()
    const { variantIds: [paid] } = await product([{ priceMinor: 900, kind: 'digital', stock: null }])
    await uploadVariantFile(ev({ userId: adminId }), paid!, { name: 'paid.pdf', data: new Uint8Array([1]) })
    await checkout([{ variantId: d, quantity: 1 }, { variantId: paid!, quantity: 1 }])
    expect(stripe.createOrderCheckout).toHaveBeenCalledTimes(1)
  })
})

describe('sales summary', () => {
  it('totals what was paid, less refunds, with the best sellers first', async () => {
    const { variantIds: [mug] } = await product([{ priceMinor: 1000, stock: null }])
    const { variantIds: [print] } = await product([{ priceMinor: 3000, stock: null }])
    const before = await (ordersGet as Handler)(ev({ userId: adminId, query: { view: 'summary', days: '7' } })) as { totals: { currency: string; orders: number; netMinor: number }[] }
    const gbpBefore = before.totals.find(t => t.currency === 'GBP') ?? { orders: 0, netMinor: 0 }

    for (const [v, q] of [[mug, 5], [print, 1]] as const) {
      const { orderId } = await checkout([{ variantId: v!, quantity: q }])
      const o = await getOrder(orderId)
      await handleOneOffCheckoutCompleted(ev(), paidSession(o, { amount_total: o.totalMinor }))
    }
    const after = await (ordersGet as Handler)(ev({ userId: adminId, query: { view: 'summary', days: '7' } })) as { totals: { currency: string; orders: number; netMinor: number }[]; bestSellers: { name: string; quantity: number }[] }
    const gbp = after.totals.find(t => t.currency === 'GBP')!
    expect(gbp.orders - gbpBefore.orders).toBe(2)
    expect(gbp.netMinor - gbpBefore.netMinor).toBe(5000 + 3000 + 395)
    expect(after.bestSellers.length).toBeGreaterThan(0)
  })

  it('only takes the lengths of time on offer', async () => {
    await expect((ordersGet as Handler)(ev({ userId: adminId, query: { view: 'summary', days: '3' } }))).rejects.toMatchObject({ statusCode: 422 })
  })
})

describe('editors handling orders', () => {
  let editorId = ''
  const settings = (config: Record<string, unknown>) => (shopPost as Handler)(ev({ userId: adminId, body: { action: 'settings', config } }))
  beforeAll(async () => {
    editorId = await seedUser(db(), { email: 'packer@checkout.test' })
    await seedRole(db(), editorId, SITE, 'editor')
  })
  afterAll(() => settings({ editorsHandleOrders: false }))

  it('keeps orders from editors until the shop lets them', async () => {
    await expect((ordersGet as Handler)(ev({ userId: editorId, query: {} }))).rejects.toMatchObject({ statusCode: 403 })
    await settings({ editorsHandleOrders: true })
    const list = await (ordersGet as Handler)(ev({ userId: editorId, query: {} })) as { orders: unknown[] }
    expect(Array.isArray(list.orders)).toBe(true)
  })

  it('lets them mark an order sent, but never refund it or see the takings', async () => {
    await settings({ editorsHandleOrders: true })
    const { variantIds: [v] } = await product([{ priceMinor: 2000 }])
    const { orderId } = await checkout([{ variantId: v!, quantity: 1 }])
    await handleOneOffCheckoutCompleted(ev(), paidSession(await getOrder(orderId)))
    await (ordersPost as Handler)(ev({ userId: editorId, body: { action: 'mark-sent', id: orderId } }))
    expect((await getOrder(orderId)).fulfilledAt).not.toBeNull()
    await expect((ordersPost as Handler)(ev({ userId: editorId, body: { action: 'refund', id: orderId } }))).rejects.toMatchObject({ statusCode: 403 })
    await expect((ordersGet as Handler)(ev({ userId: editorId, query: { view: 'summary' } }))).rejects.toMatchObject({ statusCode: 403 })
    expect(stripe.refundPayment).not.toHaveBeenCalled()
  })
})

describe('delivery options', () => {
  const settings = (config: Record<string, unknown>) => (shopPost as Handler)(ev({ userId: adminId, body: { action: 'settings', config } }))
  const standard = { id: 'standard', label: 'Standard delivery', countries: [], rateMinor: 395, perKgMinor: 0, freeOverMinor: 5000 }
  type DeliveryQuote = { shippingMinor: number; delivery: { countries: string[]; country: string; options: { id: string; label: string; priceMinor: number }[]; optionId: string | null } | null }
  const quoteFor = (lines: { variantId: string; quantity: number }[], choice: Record<string, unknown> = {}) => (publicShopPost as Handler)(ev({ body: { action: 'quote', lines, ...choice } })) as Promise<DeliveryQuote>
  beforeAll(() => settings({
    shippingCountries: ['GB', 'US'],
    deliveryOptions: [
      { id: 'uk', label: 'Royal Mail', countries: ['GB'], rateMinor: 300, perKgMinor: 100, freeOverMinor: null },
      { id: 'uk-express', label: 'Express', countries: ['GB'], rateMinor: 900, perKgMinor: 0, freeOverMinor: null },
      { id: 'world', label: 'International', countries: ['US'], rateMinor: 1500, perKgMinor: 0, freeOverMinor: null },
    ],
  }))
  afterAll(() => settings({ shippingCountries: ['GB', 'US'], deliveryOptions: [standard] }))

  it('prices each country\'s own options, by weight where the option says so', async () => {
    const { variantIds: [v] } = await product([{ priceMinor: 1000, weightGrams: 600 }])
    const lines = [{ variantId: v!, quantity: 2 }]
    const home = await quoteFor(lines)
    expect(home.delivery).toMatchObject({ countries: ['GB', 'US'], country: 'GB', optionId: 'uk' })
    expect(home.delivery!.options.map(o => [o.id, o.priceMinor])).toEqual([['uk', 300 + 2 * 100], ['uk-express', 900]])
    expect(home.shippingMinor).toBe(500)
    expect((await quoteFor(lines, { deliveryId: 'uk-express' })).shippingMinor).toBe(900)
    const abroad = await quoteFor(lines, { country: 'us', deliveryId: 'uk-express' })
    expect(abroad.delivery).toMatchObject({ country: 'US', optionId: 'world' })
    expect(abroad.shippingMinor).toBe(1500)
  })

  it('charges the chosen option, sends Stripe only that country, and keeps the choice on the order', async () => {
    const { variantIds: [v] } = await product([{ priceMinor: 2000 }])
    stripe.createOrderCheckout.mockResolvedValueOnce({ id: 'cs_express', url: 'https://checkout.stripe.test/express' })
    const { orderId } = await checkout([{ variantId: v!, quantity: 1 }], { country: 'GB', deliveryId: 'uk-express' })
    expect(await getOrder(orderId)).toMatchObject({ shippingMinor: 900, deliveryMethod: 'Express' })
    expect(stripe.createOrderCheckout.mock.calls.at(-1)![0]).toMatchObject({ shipping: { countries: ['GB'], label: 'Express', amountMinor: 900 } })
  })

  it('refuses an option that has gone, or a country the shop no longer posts to, instead of charging something else', async () => {
    const { variantIds: [v] } = await product([{ priceMinor: 2000 }])
    await expect(checkout([{ variantId: v!, quantity: 1 }], { country: 'GB', deliveryId: 'no-such-option' })).rejects.toMatchObject({ statusCode: 409 })
    await expect(checkout([{ variantId: v!, quantity: 1 }], { country: 'FR', deliveryId: 'uk' })).rejects.toMatchObject({ statusCode: 409 })
    await expect(checkout([{ variantId: v!, quantity: 1 }], { country: 'US', deliveryId: 'uk' })).rejects.toMatchObject({ statusCode: 409 })
    expect(await stockOf(v!)).toBe(5)
  })

  it('refuses when the delivery price changed since the visitor saw it, and accepts the price they were shown', async () => {
    const { variantIds: [v] } = await product([{ priceMinor: 2000 }])
    await expect(checkout([{ variantId: v!, quantity: 1 }], { country: 'GB', deliveryId: 'uk-express', shippingMinor: 500 }))
      .rejects.toMatchObject({ statusCode: 409, data: { code: 'delivery_changed' } })
    expect(await stockOf(v!)).toBe(5)
    stripe.createOrderCheckout.mockResolvedValueOnce({ id: 'cs_same', url: 'https://checkout.stripe.test/same' })
    const { orderId } = await checkout([{ variantId: v!, quantity: 1 }], { country: 'GB', deliveryId: 'uk-express', shippingMinor: 900 })
    expect(await getOrder(orderId)).toMatchObject({ shippingMinor: 900 })
  })

  it('won\'t save options that leave a country without delivery', async () => {
    await expect(settings({ shippingCountries: ['GB', 'US', 'FR'] })).rejects.toMatchObject({ statusCode: 422 })
  })
})
