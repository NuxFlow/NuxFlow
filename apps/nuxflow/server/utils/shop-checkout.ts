import type { H3Event } from 'h3'
import { and, eq, gt, inArray, isNotNull, lt, sql } from 'drizzle-orm'
import { contentItems, contentTypes, orderLines, orders, productVariants } from '@nuxflow/db/schema'
import { basketTotals, deliveryOptionsFor, deliveryPrice, DOWNLOAD_CONSENT_TEXT, type DeliveryOption, MAX_BASKET_LINES, MAX_LINE_QUANTITY, variantLabel, type ShopSettings } from '../../shared/lib/shop'
import { chargeTooSmallProblem, formatMoney } from '../../shared/lib/money'
import { useDb, type Db } from './db'
import { requireSiteId } from './site-context'
import { getShopSettings } from './shop'
import { getStripeProvider } from './payments/resolve'
import { bookingOrigin, bookingPaymentsReady } from './class-passes'
import { queuePluginHook } from './plugin-hooks'
import { normalizeEmail } from './mailing-list'
import { signLink, verifyLink } from './signed-links'
import { absoluteUrl } from './media-url'
import { publicPathForItem } from './seo'
import { sendTemplatedEmail } from './email-template'
import { notifySiteRole } from './notify'
import { waitUntil } from './cf-env'
import { getSiteInfo } from './site-info'
import { purgeContentCache } from './edge-cache'
import { createOrder, discardOrder, findOrderForSession, getOrderLines, markOrderExpired, markOrderPaid, refundPayment, type OrderLineRow, type OrderRow } from './orders'
import type { StripeCheckoutSession } from './booking-webhooks'
import { downloadLink, downloadState } from './shop-downloads'
import { getBusinessInfo } from './business'
import { collectionDays, formatCollectAt, isCollectionChoice, type CollectionDay } from '../../shared/lib/shop-collection'
import type { BasketQuote, CustomerOrder, PricedLine, SellerDetails } from '../../shared/lib/shop-types'
import type { MyBookings } from '../../shared/lib/booking-types'

export type { BasketQuote, CustomerOrder, PricedLine, SellerDetails }

/**
 * The shop's basket and checkout. The basket lives in the visitor's browser (a cookie would
 * switch the page cache off); here every price and stock level is checked again, stock is
 * taken for the order while they pay at Stripe — in one conditional statement per line, so
 * two people can't buy the last one — and given back if they don't. A payment that arrives
 * after its stock went back gets it again if it's still there, and is refunded if not: the
 * same pattern as class bookings' held places.
 */

/** How long a visitor has at Stripe. Its minimum is 30 minutes. */
const CHECKOUT_MINUTES = 31

/** Stock is kept a little past the checkout's end, so a last-second payment always has it. */
const HOLD_MS = (CHECKOUT_MINUTES + 5) * 60_000

/** Most lapsed orders the sweep handles a minute (it runs every minute). */
const SWEEP_BATCH = 25

export interface BasketRequestLine {
  variantId: string
  quantity: number
}

/**
 * Prices a basket from the database, never from what the browser says. Lines for products
 * that are gone, unpublished or off sale come back with a problem rather than an error, so
 * the basket page can say which and let the visitor carry on with the rest.
 */
export async function priceBasket(db: Db, siteId: string, lines: readonly BasketRequestLine[], locale: string): Promise<PricedLine[]> {
  const ids = [...new Set(lines.map(l => l.variantId))]
  if (!ids.length) return []
  const productType = await db.query.contentTypes.findFirst({ where: and(eq(contentTypes.siteId, siteId), eq(contentTypes.slug, 'product')), columns: { id: true } })
  const rows = productType
    ? await db.select({
        variantId: productVariants.id,
        options: productVariants.options,
        priceMinor: productVariants.priceMinor,
        stock: productVariants.stock,
        weightGrams: productVariants.weightGrams,
        kind: productVariants.kind,
        isActive: productVariants.isActive,
        imageUrl: productVariants.imageUrl,
        fileKey: productVariants.fileKey,
        productId: contentItems.id,
        title: contentItems.title,
        slug: contentItems.slug,
        ogImage: contentItems.ogImage,
        status: contentItems.status,
        visibility: contentItems.visibility,
      })
        .from(productVariants)
        .innerJoin(contentItems, and(eq(contentItems.id, productVariants.contentItemId), eq(contentItems.siteId, siteId), eq(contentItems.typeId, productType.id)))
        .where(and(eq(productVariants.siteId, siteId), inArray(productVariants.id, ids)))
    : []

  return lines.map((line) => {
    const row = rows.find(r => r.variantId === line.variantId)
    const quantity = Math.min(MAX_LINE_QUANTITY, Math.max(1, Math.floor(line.quantity)))
    if (!row || row.status !== 'published' || row.visibility !== 'public' || !row.isActive) {
      return { variantId: line.variantId, productId: '', title: 'This item', label: '', path: '/', image: null, unitMinor: 0, quantity, isDigital: false, stock: 0, weightGrams: null, problem: 'This isn\'t on sale any more.' }
    }
    const isDigital = row.kind === 'digital'
    let problem: string | null = null
    if (isDigital && !row.fileKey) problem = 'This download isn\'t ready yet.'
    else if (!isDigital && row.stock !== null && row.stock < quantity) problem = row.stock <= 0 ? 'Sold out.' : `Only ${row.stock} left.`
    return {
      variantId: row.variantId,
      productId: row.productId,
      title: row.title,
      label: variantLabel(row.options),
      path: publicPathForItem({ slug: row.slug }, locale),
      image: row.imageUrl || row.ogImage || null,
      unitMinor: row.priceMinor,
      quantity,
      isDigital,
      // Downloads never run out.
      stock: isDigital ? null : row.stock,
      weightGrams: isDigital ? null : row.weightGrams,
      problem,
    }
  })
}

/** Where a basket is posted and how: the country asked for (else the shop's first) and the option asked for (else that country's first). */
export interface DeliveryChoice {
  country?: string
  deliveryId?: string
}

function chooseDelivery(shop: ShopSettings, choice: DeliveryChoice = {}): { country: string | null; options: DeliveryOption[]; option: DeliveryOption | null } {
  const asked = choice.country?.toUpperCase()
  const country = asked && shop.shippingCountries.includes(asked) ? asked : (shop.shippingCountries[0] ?? null)
  const options = country ? deliveryOptionsFor(shop, country) : []
  const option = options.find(o => o.id === choice.deliveryId) ?? options[0] ?? null
  return { country, options, option }
}

/** What the basket page shows: today's prices, problems per line, and the totals before tax. */
export async function quoteBasket(event: H3Event, lines: readonly BasketRequestLine[], choice: DeliveryChoice = {}): Promise<BasketQuote> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const [shop, site, paymentsReady] = await Promise.all([getShopSettings(event), getSiteInfo(event, siteId), bookingPaymentsReady(event)])
  const locale = site?.locale || 'en'
  const priced = await priceBasket(db, siteId, lines.slice(0, MAX_BASKET_LINES), locale)
  const sellable = priced.filter(l => !l.problem)
  const delivery = chooseDelivery(shop, choice)
  const totals = basketTotals(sellable, delivery.option)
  const money = (minor: number) => formatMoney(minor, shop.currency, locale)
  const free = isFreeDownloads(sellable, priced.length, totals.subtotalMinor)
  return {
    // Without the stock count: visitors are only told how many are left when few are.
    lines: priced.map(({ stock: _stock, ...l }) => ({ ...l, unit: money(l.unitMinor), total: money(l.unitMinor * l.quantity) })),
    subtotal: money(totals.subtotalMinor),
    shipping: totals.needsShipping ? (totals.shippingMinor ? money(totals.shippingMinor) : 'Free') : null,
    subtotalMinor: totals.subtotalMinor,
    shippingMinor: totals.shippingMinor,
    currency: shop.currency,
    pricesIncludeTax: shop.pricesIncludeTax,
    taxAtCheckout: shop.stripeTax && !shop.pricesIncludeTax,
    cannotShip: totals.needsShipping && shop.shippingCountries.length === 0 && !shop.collectionEnabled,
    canDeliver: shop.shippingCountries.length > 0,
    delivery: totals.needsShipping && delivery.country
      ? {
          countries: shop.shippingCountries,
          country: delivery.country,
          options: delivery.options.map((o) => {
            const priceMinor = deliveryPrice(o, totals.subtotalMinor, totals.weightGrams)
            return { id: o.id, label: o.label, priceMinor, price: priceMinor ? money(priceMinor) : 'Free' }
          }),
          optionId: delivery.option?.id ?? null,
        }
      : null,
    collection: totals.needsShipping && shop.collectionEnabled
      ? { label: shop.collectionLabel, instructions: shop.collectionInstructions, days: await collectionChoices(event, shop, locale) }
      : null,
    returnsPath: shop.returnsPage ? publicPathForItem({ slug: shop.returnsPage }, locale) : null,
    paymentsReady,
    discountCodes: shop.discountCodes && !free,
    // Giving up the right to cancel is about paid-for content.
    downloadConsent: shop.downloadConsent && !free && sellable.some(l => l.isDigital),
    // Said only about a basket that's otherwise fine (lines with problems aren't counted).
    belowMinimum: !free && sellable.length > 0 && sellable.length === priced.length ? chargeTooSmallProblem(totals.subtotalMinor + totals.shippingMinor, shop.currency, locale) : null,
    free,
  }
}

/** A basket of free downloads only (nothing posted, nothing to pay): no card payment needed. */
function isFreeDownloads(lines: readonly Pick<PricedLine, 'isDigital' | 'problem'>[], allLines: number, subtotalMinor: number): boolean {
  return lines.length > 0 && lines.length === allLines && subtotalMinor === 0 && lines.every(l => l.isDigital && !l.problem)
}

// ── Taking stock and giving it back ─────────────────────────────────────────

/**
 * Takes a line's quantity from its variant's stock, only if that much is there. Untracked
 * stock (null) and downloads take nothing. Returns whether the line has what it needs.
 */
async function takeLineStock(db: Db, siteId: string, line: Pick<OrderLineRow, 'id' | 'refId' | 'quantity' | 'isDigital' | 'stockTaken'>): Promise<boolean> {
  if (line.isDigital || line.stockTaken > 0 || !line.refId) return true
  const variant = await db.query.productVariants.findFirst({ where: and(eq(productVariants.id, line.refId), eq(productVariants.siteId, siteId)), columns: { stock: true } })
  if (!variant) return false
  if (variant.stock === null) return true
  const [taken] = await db.update(productVariants)
    .set({ stock: sql`${productVariants.stock} - ${line.quantity}`, updatedAt: new Date().toISOString() })
    .where(and(eq(productVariants.id, line.refId), eq(productVariants.siteId, siteId), isNotNull(productVariants.stock), sql`${productVariants.stock} >= ${line.quantity}`))
    .returning({ id: productVariants.id })
  if (!taken) return false
  await db.update(orderLines).set({ stockTaken: line.quantity }).where(and(eq(orderLines.id, line.id), eq(orderLines.siteId, siteId)))
  return true
}

/**
 * Gives an unpaid order's stock back. Each line is claimed in one statement that also checks
 * the order still isn't paid, so a payment landing at the same moment keeps its stock.
 * `paidToo` is for a paid order being refunded because part of it couldn't be had.
 */
export async function releaseOrderStock(db: Db, siteId: string, orderId: string, opts: { paidToo?: boolean } = {}): Promise<void> {
  const lines = await db.query.orderLines.findMany({ where: and(eq(orderLines.orderId, orderId), eq(orderLines.siteId, siteId), gt(orderLines.stockTaken, 0)) })
  for (const line of lines) {
    const [claimed] = await db.update(orderLines)
      .set({ stockTaken: 0 })
      .where(and(
        eq(orderLines.id, line.id),
        eq(orderLines.siteId, siteId),
        eq(orderLines.stockTaken, line.stockTaken),
        opts.paidToo ? undefined : sql`(select ${orders.status} from ${orders} where ${orders.id} = ${orderLines.orderId} and ${orders.siteId} = ${siteId}) in ('pending', 'expired', 'cancelled')`,
      ))
      .returning({ id: orderLines.id })
    if (!claimed || !line.refId) continue
    await db.update(productVariants)
      .set({ stock: sql`${productVariants.stock} + ${line.stockTaken}`, updatedAt: new Date().toISOString() })
      .where(and(eq(productVariants.id, line.refId), eq(productVariants.siteId, siteId), isNotNull(productVariants.stock)))
  }
}

// ── Checkout ────────────────────────────────────────────────────────────────

export interface ShopCheckoutRequest {
  lines: BasketRequestLine[]
  email?: string
  acceptedTerms: boolean
  /** A download buyer's "I want it now and lose my right to cancel" (DOWNLOAD_CONSENT_TEXT). */
  acceptedDownloadTerms?: boolean
  /** This browser's last checkout, which a new one replaces (it came back without paying). */
  previous?: { orderId: string; token: string }
  /** Posted goods: sent, or collected at `collectAt` (one of collectionChoices()). */
  fulfilment?: 'delivery' | 'collect'
  collectAt?: string
  /** Posted goods: the country they go to and the delivery option (quoteBasket()'s choices). */
  country?: string
  deliveryId?: string
  /** The delivery price the basket page showed, so a price change since is caught (QA BUG-024). */
  shippingMinor?: number
}

/** The days and times this shop's orders can be collected, from now. */
export async function collectionChoices(event: H3Event, shop: ShopSettings, locale: string): Promise<CollectionDay[]> {
  const site = await getSiteInfo(event, requireSiteId(event))
  return collectionDays({
    info: await getBusinessInfo(event),
    timeZone: site?.timezone || 'UTC',
    leadMinutes: shop.collectionLeadMinutes,
    days: shop.collectionDays,
    now: new Date(),
    locale,
  })
}

/**
 * Someone back from Stripe without paying who presses Pay again: their earlier checkout is
 * closed and its stock let go first, so they aren't competing with their own basket. If the
 * earlier one was paid after all, its webhook is on the way, and a second order is refused.
 */
/**
 * Closes this browser's unpaid checkout and gives its stock back: when they start another, or
 * come back from Stripe without paying (Stripe's "back" link), instead of holding it for the
 * full half hour. Stripe's page is closed first, so it can't be paid afterwards; if it
 * already was, nothing changes and `paid` says so. Needs the order's signed token, which only
 * the browser that started it holds.
 */
export async function closeUnpaidCheckout(event: H3Event, previous: { orderId: string; token: string }): Promise<'closed' | 'paid' | 'nothing'> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  if (!(await verifyOrderToken(siteId, previous.orderId, previous.token))) return 'nothing'
  const order = await db.query.orders.findFirst({ where: and(eq(orders.id, previous.orderId), eq(orders.siteId, siteId)) })
  if (!order) return 'nothing'
  if (order.status === 'paid' || order.status === 'partially_refunded' || order.status === 'refunded') return 'paid'
  if (order.status !== 'pending') return 'nothing'
  if (order.stripeSessionId) {
    const stripe = await getStripeProvider(event)
    const session = await stripe.getCheckoutSession(order.stripeSessionId).catch(() => null)
    if (session?.status === 'complete') return 'paid'
    // If Stripe can't be asked, the stock goes back anyway: a payment that still lands takes
    // it again, or is refunded (settleShopOrder).
    if (session?.status === 'open') await stripe.expireCheckoutSession(session.id).catch(() => null)
  }
  const expired = await db.update(orders).set({ status: 'expired', updatedAt: new Date().toISOString() })
    .where(and(eq(orders.id, order.id), eq(orders.siteId, siteId), eq(orders.status, 'pending')))
    .returning({ id: orders.id })
  if (expired.length) await releaseOrderStock(db, siteId, order.id)
  return expired.length ? 'closed' : 'nothing'
}

async function replacePreviousCheckout(event: H3Event, previous: { orderId: string; token: string }): Promise<void> {
  if (await closeUnpaidCheckout(event, previous) === 'paid') {
    conflict('Your earlier payment for this basket went through. Check your email for the receipt.', { code: 'already_paid' })
  }
}

/**
 * Starts paying for a basket: a pending order with the stock taken, then Stripe Checkout.
 * Refuses (409, naming the line) rather than quietly dropping something that has sold out
 * since the basket page was loaded.
 */
export async function startShopCheckout(event: H3Event, input: ShopCheckoutRequest): Promise<{ url: string; orderId: string; token: string }> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const [shop, site] = await Promise.all([getShopSettings(event), getSiteInfo(event, siteId)])
  if (input.previous) await replacePreviousCheckout(event, input.previous)
  const locale = site?.locale || 'en'

  const merged = new Map<string, number>()
  for (const l of input.lines) merged.set(l.variantId, Math.min(MAX_LINE_QUANTITY, (merged.get(l.variantId) ?? 0) + l.quantity))
  const priced = await priceBasket(db, siteId, [...merged].map(([variantId, quantity]) => ({ variantId, quantity })), locale)
  if (!priced.length) validationError('Your basket is empty.')
  const problem = priced.find(l => l.problem)
  if (problem) conflict(`${problem.title}${problem.label ? ` (${problem.label})` : ''}: ${problem.problem}`, { variantId: problem.variantId })

  const delivery = chooseDelivery(shop, { country: input.country, deliveryId: input.deliveryId })
  const delivered = basketTotals(priced, delivery.option)
  const free = isFreeDownloads(priced, priced.length, delivered.subtotalMinor)
  if (free && !input.email) validationError('Please give your email address, so we can send your download.')
  if (!free && !(await bookingPaymentsReady(event))) httpError({ status: 503, message: 'Online payments aren\'t available right now.' })
  // Click and collect: free, with a time that's still on offer now (the basket page may be old).
  const collecting = delivered.needsShipping && input.fulfilment === 'collect'
  if (collecting) {
    if (!shop.collectionEnabled) conflict('This shop isn\'t offering collection at the moment.')
    const days = await collectionChoices(event, shop, locale)
    if (!input.collectAt || !isCollectionChoice(days, input.collectAt)) conflict('That collection time isn\'t available any more. Please choose another.')
  }
  else if (delivered.needsShipping && !shop.shippingCountries.length) {
    conflict(shop.collectionEnabled ? 'Please choose a time to collect your order.' : 'This shop isn\'t posting anything at the moment.')
  }
  else if (delivered.needsShipping) {
    // The basket page may be older than a settings change: say so rather than charge another price.
    if (input.country && input.country.toUpperCase() !== delivery.country) conflict('This shop doesn\'t post to that country. Please choose another.', { code: 'delivery_changed' })
    if (input.deliveryId && input.deliveryId !== delivery.option?.id) conflict('That delivery option isn\'t available any more. Please choose another.', { code: 'delivery_changed' })
    if (!delivery.option) conflict('This shop isn\'t posting to that country at the moment.')
    // Same country and option, but its price changed since the quote: never charge more (or
    // less) than the basket showed.
    if (input.shippingMinor !== undefined && input.shippingMinor !== delivered.shippingMinor) {
      const now = delivered.shippingMinor ? formatMoney(delivered.shippingMinor, shop.currency, locale) : 'free'
      conflict(`Delivery for this order is now ${now}. Please check your basket and try again.`, { code: 'delivery_changed' })
    }
  }
  const totals = collecting ? { ...delivered, shippingMinor: 0 } : delivered
  if (shop.returnsPage && !input.acceptedTerms) validationError('Please confirm you\'ve read the returns policy.')
  const needsDownloadConsent = shop.downloadConsent && !free && priced.some(l => l.isDigital)
  if (needsDownloadConsent && !input.acceptedDownloadTerms) validationError('Please tick the box about your download to carry on.')
  const tooSmall = free ? null : chargeTooSmallProblem(totals.subtotalMinor + totals.shippingMinor, shop.currency, locale)
  if (tooSmall) conflict(tooSmall, { code: 'below_minimum' })

  const now = new Date()
  const email = input.email ? normalizeEmail(input.email) : ''
  const order = await createOrder(db, siteId, {
    email,
    currency: shop.currency,
    lines: priced.map(l => ({
      kind: 'product',
      refId: l.variantId,
      productId: l.productId,
      isDigital: l.isDigital,
      name: l.title,
      description: l.label || null,
      quantity: l.quantity,
      unitMinor: l.unitMinor,
    })),
    totalMinor: totals.subtotalMinor + totals.shippingMinor,
    shippingMinor: totals.shippingMinor,
    holdExpiresAt: new Date(now.getTime() + HOLD_MS).toISOString(),
    termsAcceptedAt: input.acceptedTerms ? now.toISOString() : null,
    downloadConsentAt: needsDownloadConsent ? now.toISOString() : null,
  })

  if (collecting) {
    await db.update(orders).set({ fulfilment: 'collect', collectAt: input.collectAt!, updatedAt: new Date().toISOString() })
      .where(and(eq(orders.id, order.id), eq(orders.siteId, siteId)))
  }
  else if (delivered.needsShipping && delivery.option) {
    // Who packs it needs to know whether it was paid to go express.
    await db.update(orders).set({ deliveryMethod: delivery.option.label, updatedAt: new Date().toISOString() })
      .where(and(eq(orders.id, order.id), eq(orders.siteId, siteId)))
  }

  const lines = await getOrderLines(db, siteId, order.id)
  for (const line of lines) {
    if (await takeLineStock(db, siteId, line)) continue
    // Someone else got the last one between pricing and here.
    await db.update(orders).set({ status: 'cancelled', updatedAt: new Date().toISOString() }).where(and(eq(orders.id, order.id), eq(orders.siteId, siteId)))
    await releaseOrderStock(db, siteId, order.id)
    await discardOrder(db, siteId, order.id).catch(() => null)
    conflict(`${line.name}${line.description ? ` (${line.description})` : ''}: sold out while you were looking.`, { variantId: line.refId })
  }

  const origin = bookingOrigin(event)
  const token = await orderToken(siteId, order.id)
  const successUrl = `${origin}/checkout/thanks?${new URLSearchParams({ order: order.id, token })}`
  if (free) {
    await completeFreeOrder(event, order.id)
    return { url: successUrl, orderId: order.id, token }
  }
  try {
    const stripe = await getStripeProvider(event)
    const session = await stripe.createOrderCheckout({
      customerEmail: email || undefined,
      currency: shop.currency,
      lines: priced.map(l => {
        const image = l.image ? absoluteUrl(l.image, origin) : null
        return { name: l.title, description: l.label || undefined, image: image && /^https:\/\//.test(image) ? image : undefined, unitMinor: l.unitMinor, quantity: l.quantity }
      }),
      // Collected orders aren't posted, so Stripe asks for no address.
      // Only the country priced here: Stripe can't change the price if another address is typed.
      shipping: totals.needsShipping && !collecting && delivery.country && delivery.option ? { countries: [delivery.country], label: delivery.option.label, amountMinor: totals.shippingMinor } : null,
      automaticTax: shop.stripeTax,
      pricesIncludeTax: shop.pricesIncludeTax,
      successUrl,
      // The basket page closes this checkout and gives its stock back (closeUnpaidCheckout).
      cancelUrl: `${origin}/checkout?back=1`,
      metadata: { nuxflowKind: 'order', siteId, orderId: order.id },
      expiresInMinutes: CHECKOUT_MINUTES,
      allowPromotionCodes: shop.discountCodes,
      collectPhone: shop.askPhone,
      noteLabel: shop.askNote ? shop.noteLabel : undefined,
    })
    if (!session.url) throw new Error('Stripe returned no checkout address')
    await db.update(orders).set({ stripeSessionId: session.id, updatedAt: new Date().toISOString() }).where(and(eq(orders.id, order.id), eq(orders.siteId, siteId)))
    return { url: session.url, orderId: order.id, token }
  }
  catch (err) {
    console.error('[shop] Checkout failed:', err)
    await db.update(orders).set({ status: 'cancelled', updatedAt: new Date().toISOString() }).where(and(eq(orders.id, order.id), eq(orders.siteId, siteId)))
    await releaseOrderStock(db, siteId, order.id)
    await discardOrder(db, siteId, order.id).catch(() => null)
    // Our table of minimums is a guide: Stripe's rule follows the account's own currency.
    if ((err as { code?: unknown } | null)?.code === 'amount_too_small') {
      conflict('This order is below the smallest amount we can take by card. Please add something else to your basket.', { code: 'below_minimum' })
    }
    httpError({ status: 502, message: 'We couldn\'t reach the payment provider. Please try again in a few minutes.' })
  }
}

// ── After Stripe ────────────────────────────────────────────────────────────

interface StripeShopSession extends StripeCheckoutSession {
  custom_fields?: { key: string; text?: { value?: string | null } | null }[] | null
  shipping_details?: { name?: string | null; phone?: string | null; address?: StripeAddress | null } | null
  collected_information?: { shipping_details?: { name?: string | null; address?: StripeAddress | null } | null } | null
}

interface StripeAddress { line1?: string | null; line2?: string | null; city?: string | null; state?: string | null; postal_code?: string | null; country?: string | null }

function shippingFrom(session: StripeShopSession): OrderRow['shippingAddress'] {
  // Newer API versions put it under collected_information; older ones at the top.
  const details = session.collected_information?.shipping_details ?? session.shipping_details
  const a = details?.address
  if (!details || !a) return null
  const phone = (details as { phone?: string | null }).phone ?? session.customer_details?.phone ?? null
  return { name: details.name ?? null, phone, line1: a.line1 ?? null, line2: a.line2 ?? null, city: a.city ?? null, state: a.state ?? null, postalCode: a.postal_code ?? null, country: a.country ?? null }
}

/**
 * A shop checkout was paid. Safe to run twice. If the order's stock went back while they
 * were paying, it's taken again if it's still there; if not, they get their money back
 * straight away and are told.
 */
export async function settleShopOrder(event: H3Event, session: StripeShopSession): Promise<void> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const existing = await findOrderForSession(db, siteId, session)
  if (!existing) {
    console.warn(`[shop] Paid checkout ${session.id} has no order`)
    return
  }
  const intent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id ?? null
  const { order, newlyPaid } = await markOrderPaid(db, siteId, existing, {
    id: session.id,
    paymentIntentId: intent,
    totalMinor: session.amount_total ?? existing.totalMinor,
    taxMinor: session.total_details?.amount_tax ?? 0,
    shippingMinor: session.total_details?.amount_shipping ?? existing.shippingMinor,
    discountMinor: session.total_details?.amount_discount ?? 0,
    name: session.customer_details?.name ?? null,
  })
  if (!newlyPaid) return

  const email = order.email || (session.customer_details?.email ? normalizeEmail(session.customer_details.email) : '')
  const shippingAddress = shippingFrom(session)
  const phone = (session.customer_details?.phone || shippingAddress?.phone || '').slice(0, 40) || null
  const discountCode = order.discountMinor > 0 ? await promotionCodesFor(event, session.id) : null
  const customerNote = session.custom_fields?.find(f => f.key === 'note')?.text?.value?.trim().slice(0, 255) || null
  await db.update(orders)
    .set({ email, shippingAddress, phone, discountCode, customerNote, holdExpiresAt: null, updatedAt: new Date().toISOString() })
    .where(and(eq(orders.id, order.id), eq(orders.siteId, siteId)))

  const lines = await getOrderLines(db, siteId, order.id)
  let short = false
  for (const line of lines) {
    if (!(await takeLineStock(db, siteId, line))) {
      short = true
      break
    }
  }
  const paid = { ...order, email, phone, discountCode, customerNote }
  if (short) {
    await refundUnfulfillable(event, paid)
    return
  }

  await afterOrderPaid(event, paid, lines)
}

/** A shop order is paid (or a free one placed): the receipt, the team, plugins, stock. */
async function afterOrderPaid(event: H3Event, order: OrderRow, lines: OrderLineRow[]): Promise<void> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  await sendOrderConfirmation(event, order).catch(err => console.error('[shop] Order email failed:', err))
  notifyShopTeam(event, `New order #${order.number}`, order.totalMinor
    ? `${order.name || order.email || 'Someone'} paid ${formatMoney(order.totalMinor, order.currency)}.`
    : `${order.email || 'Someone'} took a free download.`)
  await warnLowStock(event, db, siteId, lines).catch(err => console.error('[shop] Low-stock check failed:', err))
  queuePluginHook(event, siteId, 'order.paid', {
    orderId: order.id,
    number: order.number,
    kind: 'shop',
    email: order.email,
    name: order.name,
    currency: order.currency,
    totalMinor: order.totalMinor,
    lineCount: lines.length,
  })
  await purgeSoldOut(event, db, siteId, lines)
}

/**
 * A basket of free downloads, placed without Stripe: the order is complete at once
 * (provider `free`, nothing charged, nothing to refund) and the receipt carries the links.
 */
async function completeFreeOrder(event: H3Event, orderId: string): Promise<void> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const now = new Date().toISOString()
  const [order] = await db.update(orders)
    .set({ status: 'paid', paidAt: now, provider: 'free', totalMinor: 0, holdExpiresAt: null, updatedAt: now })
    .where(and(eq(orders.id, orderId), eq(orders.siteId, siteId), eq(orders.status, 'pending')))
    .returning()
  if (!order) return
  await afterOrderPaid(event, order, await getOrderLines(db, siteId, orderId))
}

/**
 * Which discount code(s) the customer typed, for the order and the receipt. Best effort: the
 * amount is already recorded from the session, so a failure here only loses the name.
 */
export async function promotionCodesFor(event: H3Event, sessionId: string): Promise<string | null> {
  try {
    const stripe = await getStripeProvider(event)
    const codes = await stripe.getCheckoutPromotionCodes(sessionId)
    return codes.length ? codes.join(', ').slice(0, 200) : null
  }
  catch (err) {
    console.error('[shop] Reading the discount code failed:', err)
    return null
  }
}

/** Paid after its stock had gone back, and it's gone: every line goes back to stock, the money back to them. */
async function refundUnfulfillable(event: H3Event, order: OrderRow): Promise<void> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  // Whatever this attempt did manage to take goes back.
  await releaseOrderStock(db, siteId, order.id, { paidToo: true })
  if (order.stripePaymentIntentId) {
    await refundPayment(event, { paymentIntentId: order.stripePaymentIntentId, idempotencyKey: `order-nostock-${order.id}`, reason: 'Sold out before the payment arrived' })
  }
  else {
    // Nothing was charged (a 100%-off code), so there's no refund to move the status on:
    // the order is closed here, and a redelivered webhook can't mark it paid again.
    await db.update(orders).set({ status: 'refunded', updatedAt: new Date().toISOString() })
      .where(and(eq(orders.id, order.id), eq(orders.siteId, siteId)))
  }
  if (order.email) {
    await sendTemplatedEmail(event, {
      to: order.email,
      subject: `Your order #${order.number} couldn't be completed`,
      category: 'shop_order',
      template: {
        heading: 'Sorry, it sold out',
        paragraphs: order.totalMinor > 0 && order.stripePaymentIntentId
          ? [
              'Your payment reached us after the last one had gone, so we couldn\'t send your order.',
              `We've refunded the full ${formatMoney(order.totalMinor, order.currency)} to the card you paid with. It usually shows within 5 to 10 working days.`,
            ]
          // A 100%-off code: nothing was taken, so there's nothing to give back.
          : ['Your order reached us after the last one had gone, so we couldn\'t send it. You haven\'t been charged.'],
      },
    }).catch(err => console.error('[shop] Refund email failed:', err))
  }
  notifyShopTeam(event, `Order #${order.number} refunded`, 'It was paid after its stock had gone, so the customer was refunded automatically.')
}

/**
 * After a paid order: tells the team about each variant this order took to the shop's
 * low-stock level (as it crosses it) or sold out, naming the product and what's left.
 */
async function warnLowStock(event: H3Event, db: Db, siteId: string, lines: OrderLineRow[]): Promise<void> {
  const shop = await getShopSettings(event)
  if (shop.lowStockAt <= 0) return
  const taken = lines.filter(l => !l.isDigital && l.refId && l.stockTaken > 0)
  if (!taken.length) return
  const variants = await db.select({ id: productVariants.id, stock: productVariants.stock, productId: productVariants.contentItemId })
    .from(productVariants)
    .where(and(eq(productVariants.siteId, siteId), inArray(productVariants.id, taken.map(l => l.refId!))))
  for (const line of taken) {
    const v = variants.find(x => x.id === line.refId)
    if (!v || v.stock === null || v.stock > shop.lowStockAt) continue
    // Once as it falls to the level, and again when it sells out.
    const crossed = v.stock + line.stockTaken > shop.lowStockAt
    if (!crossed && v.stock !== 0) continue
    const what = `${line.name}${line.description ? ` (${line.description})` : ''}`
    waitUntil(event, notifySiteRole(event, {
      siteId,
      minRole: 'admin',
      type: 'shop.low_stock',
      title: v.stock === 0 ? `${what} has sold out` : `${what} is running low`,
      body: v.stock === 0 ? 'None left. Add more stock in the product\'s editor to sell it again.' : `${v.stock} left.`,
      pushUrl: `/admin/content/${v.productId}`,
    }).catch(err => console.error('[shop] Low-stock notification failed:', err)))
  }
}

/** A product that just sold out: its cached page still says it's available. */
async function purgeSoldOut(event: H3Event, db: Db, siteId: string, lines: OrderLineRow[]): Promise<void> {
  const ids = lines.filter(l => l.stockTaken > 0 && l.refId).map(l => l.refId!)
  if (!ids.length) return
  const out = await db.select({ productId: productVariants.contentItemId }).from(productVariants)
    .where(and(eq(productVariants.siteId, siteId), inArray(productVariants.id, ids), eq(productVariants.stock, 0)))
  if (!out.length) return
  const items = await db.select({ slug: contentItems.slug }).from(contentItems)
    .where(and(eq(contentItems.siteId, siteId), inArray(contentItems.id, [...new Set(out.map(o => o.productId))])))
  await purgeContentCache(event, { published: true, slugs: items.map(i => i.slug) }).catch(err => console.error('[shop] Cache purge failed:', err))
}

/**
 * A refunded order's posted goods go back on sale (the owner ticked "Put back in stock"):
 * every line's stock returns, and the products' cached pages forget "sold out". Returns how
 * many items went back. Safe twice: a line's stock is only given back once.
 */
export async function restockOrder(event: H3Event, orderId: string): Promise<number> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const lines = await db.query.orderLines.findMany({ where: and(eq(orderLines.orderId, orderId), eq(orderLines.siteId, siteId), gt(orderLines.stockTaken, 0)) })
  if (!lines.length) return 0
  await releaseOrderStock(db, siteId, orderId, { paidToo: true })
  const productIds = [...new Set(lines.map(l => l.productId).filter((id): id is string => Boolean(id)))]
  if (productIds.length) {
    const items = await db.select({ slug: contentItems.slug }).from(contentItems)
      .where(and(eq(contentItems.siteId, siteId), inArray(contentItems.id, productIds)))
    await purgeContentCache(event, { published: true, slugs: items.map(i => i.slug) }).catch(err => console.error('[shop] Cache purge failed:', err))
  }
  return lines.reduce((sum, l) => sum + l.stockTaken, 0)
}

/** A shop checkout closed unpaid: its stock goes back. */
export async function expireShopOrder(event: H3Event, session: StripeCheckoutSession): Promise<void> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const expired = await markOrderExpired(db, siteId, session.id)
  if (expired) await releaseOrderStock(db, siteId, expired.id)
}

/**
 * The every-minute sweep, across every site: orders whose hold has run out without payment
 * (their expiry webhook may never have come) give their stock back.
 */
export async function releaseLapsedHolds(db: Db, now = new Date()): Promise<number> {
  const lapsed = await db.update(orders)
    .set({ status: 'expired', updatedAt: now.toISOString() })
    .where(inArray(orders.id, db.select({ id: orders.id }).from(orders)
      .where(and(eq(orders.status, 'pending'), isNotNull(orders.holdExpiresAt), lt(orders.holdExpiresAt, now.toISOString())))
      .limit(SWEEP_BATCH)))
    .returning({ id: orders.id, siteId: orders.siteId })
  for (const order of lapsed) await releaseOrderStock(db, order.siteId, order.id)
  return lapsed.length
}

// ── The customer's own view ─────────────────────────────────────────────────

/** Proves a link to one order was sent by this site. Nothing is stored. */
export function orderToken(siteId: string, orderId: string): Promise<string> {
  return signLink('shop-order', siteId, orderId)
}

export async function verifyOrderToken(siteId: string, orderId: string, token: string): Promise<boolean> {
  return verifyLink(token, 'shop-order', siteId, orderId)
}

export async function orderLink(event: H3Event, order: Pick<OrderRow, 'id' | 'siteId'>): Promise<string> {
  return `${bookingOrigin(event)}/checkout/order?${new URLSearchParams({ order: order.id, token: await orderToken(order.siteId, order.id) })}`
}

function notifyShopTeam(event: H3Event, title: string, body: string): void {
  waitUntil(event, notifySiteRole(event, {
    siteId: requireSiteId(event),
    minRole: 'admin',
    type: 'shop.order',
    title,
    body,
    pushUrl: '/admin/orders',
  }).catch(err => console.error('[shop] Team notification failed:', err)))
}

/**
 * Who sold it, for the receipt and the order page: Admin → Shop's receipt details, falling
 * back to Settings → Business, then the site's name. UK/EU rules expect a distance sale's
 * confirmation to name the trader and give a geographic address.
 */
export async function sellerDetails(event: H3Event, shop: ShopSettings, siteName: string | undefined, locale: string): Promise<SellerDetails> {
  const business = await getBusinessInfo(event)
  const ownAddress = shop.receiptAddress.split(/\r?\n/).map(l => l.trim()).filter(Boolean).join(', ')
  const businessAddress = business ? [business.street, business.locality, business.region, business.postcode, business.country].filter(Boolean).join(', ') : ''
  return {
    name: shop.receiptName || business?.name || siteName || 'This shop',
    address: ownAddress || businessAddress || null,
    vatNumber: shop.vatNumber || null,
    companyNumber: shop.companyNumber || null,
    email: business?.email || null,
    phone: business?.phone || null,
    returnsUrl: shop.returnsPage ? `${bookingOrigin(event)}${publicPathForItem({ slug: shop.returnsPage }, locale)}` : null,
  }
}

/** The receipt's lines about the seller, in the order a reader looks for them. */
function sellerLines(seller: SellerDetails, opts: { vatIncluded: boolean }): string[] {
  const contact = [seller.email, seller.phone].filter(Boolean).join(' · ')
  return [
    `Sold by: ${seller.name}${seller.address ? `, ${seller.address}` : ''}`,
    ...(seller.vatNumber ? [`VAT number: ${seller.vatNumber}${opts.vatIncluded ? '. Prices include VAT.' : ''}`] : []),
    ...(seller.companyNumber ? [`Company number: ${seller.companyNumber}`] : []),
    ...(contact ? [`Questions about your order: ${contact}`] : []),
    ...(seller.returnsUrl ? [`Returns and cancellations: ${seller.returnsUrl}`] : []),
  ]
}

/** "Discount (SUMMER10)", or "Discount" when the code isn't known. */
function discountLabel(code: string | null): string {
  return code ? `Discount (${code})` : 'Discount'
}

/** The receipt's lines about collecting: when, and the shop's own instructions. */
async function collectionLines(event: H3Event, collectAt: string, locale: string): Promise<string[]> {
  const shop = await getShopSettings(event)
  return [
    `${shop.collectionLabel}: ${formatCollectAt(collectAt, locale)}`,
    ...(shop.collectionInstructions ? [shop.collectionInstructions] : []),
  ]
}

/** "2 December 2026", in the site's language and time zone. */
function formatOrderDate(iso: string, locale: string, timeZone?: string | null): string {
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: timeZone || 'UTC' }).format(new Date(iso))
  }
  catch {
    return iso.slice(0, 10)
  }
}

/** The receipt: what they bought, where it's going, and the link to their order and downloads. */
export async function sendOrderConfirmation(event: H3Event, order: OrderRow): Promise<void> {
  if (!order.email) return
  const db = useDb(event)
  const site = await getSiteInfo(event, order.siteId)
  const locale = site?.locale || 'en'
  const money = (minor: number) => formatMoney(minor, order.currency, locale)
  const lines = await getOrderLines(db, order.siteId, order.id)
  const fresh = await db.query.orders.findFirst({ where: and(eq(orders.id, order.id), eq(orders.siteId, order.siteId)) }) ?? order
  const address = fresh.shippingAddress
  const paragraphs = [
    fresh.provider === 'free'
      ? 'Thank you. Here is your order, with your download below.'
      : 'Thank you. Your payment has gone through, and this is your receipt.',
    ...(fresh.paidAt ? [`Order date: ${formatOrderDate(fresh.paidAt, locale, site?.timezone)}`] : []),
    ...lines.map(l => `${l.quantity} × ${l.name}${l.description ? ` (${l.description})` : ''}: ${money(l.totalMinor)}`),
    ...(fresh.discountMinor ? [`${discountLabel(fresh.discountCode)}: −${money(fresh.discountMinor)}`] : []),
    ...(fresh.shippingMinor ? [`Delivery${fresh.deliveryMethod ? ` (${fresh.deliveryMethod})` : ''}: ${money(fresh.shippingMinor)}`] : []),
    ...(fresh.taxMinor ? [`Tax: ${money(fresh.taxMinor)}`] : []),
    fresh.provider === 'free' ? 'Total: free' : `Total paid: ${money(fresh.totalMinor)}`,
    ...(address ? [`Posting to: ${[address.name, address.line1, address.line2, address.city, address.state, address.postalCode, address.country].filter(Boolean).join(', ')}`] : []),
    ...(fresh.fulfilment === 'collect' && fresh.collectAt ? await collectionLines(event, fresh.collectAt, locale) : []),
    ...(fresh.customerNote ? [`Your note: ${fresh.customerNote}`] : []),
  ]
  const hasDownloads = lines.some(l => l.isDigital)
  // The rules ask for the buyer's agreement to be confirmed in writing, so it's in the receipt.
  if (hasDownloads && fresh.downloadConsentAt) {
    paragraphs.push(`At checkout you ticked: "${DOWNLOAD_CONSENT_TEXT}"`)
  }
  const shop = await getShopSettings(event)
  const seller = await sellerDetails(event, shop, site?.name, locale)
  // Stripe Tax shows tax as its own line; otherwise the prices entered already include it.
  paragraphs.push(...sellerLines(seller, { vatIncluded: shop.pricesIncludeTax && !fresh.taxMinor }))
  await sendTemplatedEmail(event, {
    to: order.email,
    subject: `Order #${order.number} confirmed`,
    category: 'shop_order',
    template: {
      preheader: `Your order from ${site?.name ?? 'us'} is confirmed.`,
      heading: `Order #${order.number}`,
      paragraphs,
      action: { label: hasDownloads ? 'View your order and downloads' : 'View your order', url: await orderLink(event, order) },
      footnote: 'Keep this email: the button is how you get back to your order.',
    },
  })
}

/** How many past orders the emailed "my orders" link lists. */
const MY_ORDERS_LIMIT = 50

/**
 * Someone's paid orders on this site, newest first, for the signed "my orders and bookings"
 * page (/booking/my): the address is already proven by that link.
 */
export async function customerOrderList(event: H3Event, email: string): Promise<MyBookings['orders']> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const rows = await db.query.orders.findMany({
    where: and(eq(orders.siteId, siteId), eq(orders.email, normalizeEmail(email)), inArray(orders.status, ['paid', 'partially_refunded', 'refunded'])),
    orderBy: (o, { desc }) => [desc(o.paidAt), desc(o.createdAt)],
    limit: MY_ORDERS_LIMIT,
  })
  if (!rows.length) return []
  const site = await getSiteInfo(event, siteId)
  const locale = site?.locale || 'en'
  const lines = await db.select({ orderId: orderLines.orderId, name: orderLines.name, quantity: orderLines.quantity })
    .from(orderLines)
    .where(and(eq(orderLines.siteId, siteId), inArray(orderLines.orderId, rows.map(r => r.id))))
    .orderBy(orderLines.sortOrder)
  return Promise.all(rows.map(async (o) => {
    const own = lines.filter(l => l.orderId === o.id)
    const first = own[0]
    const name = first ? (first.quantity > 1 ? `${first.quantity} × ${first.name}` : first.name) : ''
    return {
      id: o.id,
      number: o.number,
      date: formatOrderDate(o.paidAt ?? o.createdAt, locale, site?.timezone),
      items: own.length > 1 ? `${name} and ${own.length - 1} more` : name,
      total: o.totalMinor === 0 ? 'Free' : formatMoney(o.totalMinor, o.currency, locale),
      status: o.status as 'paid' | 'partially_refunded' | 'refunded',
      url: await orderLink(event, o),
    }
  }))
}

/**
 * "Your order is on its way": sent when the team marks a posted order as sent and ticks the
 * box. Lists what was posted (downloads are already theirs) and the tracking details.
 */
export async function sendOrderSentEmail(event: H3Event, order: OrderRow): Promise<void> {
  if (!order.email) return
  const db = useDb(event)
  const site = await getSiteInfo(event, order.siteId)
  const lines = (await getOrderLines(db, order.siteId, order.id)).filter(l => l.kind === 'product' && !l.isDigital)
  const paragraphs = [
    'Good news: your order is on its way.',
    ...lines.map(l => `${l.quantity} × ${l.name}${l.description ? ` (${l.description})` : ''}`),
    ...(order.trackingNumber ? [`Tracking number: ${order.trackingNumber}`] : []),
    ...(order.trackingUrl ? [`Track your parcel: ${order.trackingUrl}`] : []),
  ]
  const address = order.shippingAddress
  if (address) paragraphs.push(`Posted to: ${[address.name, address.line1, address.line2, address.city, address.state, address.postalCode, address.country].filter(Boolean).join(', ')}`)
  await sendTemplatedEmail(event, {
    to: order.email,
    subject: `Order #${order.number} is on its way`,
    category: 'shop_order',
    template: {
      preheader: `Your order from ${site?.name ?? 'us'} has been sent.`,
      heading: `Order #${order.number} is on its way`,
      paragraphs,
      action: { label: 'View your order', url: await orderLink(event, order) },
    },
  })
}

/**
 * What the signed order link shows its customer: the order, where it's going, and a download
 * link for each digital line once paid. Null for a wrong token or an unknown order.
 */
export async function customerOrderView(event: H3Event, orderId: string, token: string): Promise<CustomerOrder | null> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  if (!(await verifyOrderToken(siteId, orderId, token))) return null
  const order = await db.query.orders.findFirst({ where: and(eq(orders.id, orderId), eq(orders.siteId, siteId)) })
  if (!order) return null
  const [lines, shop, site] = await Promise.all([getOrderLines(db, siteId, orderId), getShopSettings(event), getSiteInfo(event, siteId)])
  const locale = site?.locale || 'en'
  const money = (minor: number) => formatMoney(minor, order.currency, locale)
  const paid = (order.status === 'paid' || order.status === 'partially_refunded') && Boolean(order.paidAt)
  return {
    number: order.number,
    status: order.status,
    email: order.email,
    paidAt: order.paidAt,
    createdAt: order.createdAt,
    subtotal: money(order.subtotalMinor),
    discount: order.discountMinor ? { label: discountLabel(order.discountCode), amount: `−${money(order.discountMinor)}` } : null,
    shipping: order.shippingMinor ? money(order.shippingMinor) : null,
    deliveryMethod: order.fulfilment === 'collect' ? null : order.deliveryMethod,
    tax: order.taxMinor ? money(order.taxMinor) : null,
    total: money(order.totalMinor),
    refunded: order.refundedMinor ? money(order.refundedMinor) : null,
    shippingAddress: order.shippingAddress,
    // Click and collect: when, and where/how (the shop's own words).
    collection: order.fulfilment === 'collect' && order.collectAt
      ? { when: formatCollectAt(order.collectAt, locale), label: shop.collectionLabel, instructions: shop.collectionInstructions }
      : null,
    seller: await sellerDetails(event, shop, site?.name, locale),
    note: order.customerNote,
    // Shown as the receipt shows them (QA GAP-015).
    phone: order.phone ?? null,
    downloadConsent: order.downloadConsentAt && lines.some(l => l.isDigital) ? DOWNLOAD_CONSENT_TEXT : null,
    fulfilled: order.fulfilledAt
      ? {
          kind: order.fulfilment === 'collect' ? 'collected' : 'sent',
          when: formatOrderDate(order.fulfilledAt, locale, site?.timezone),
          trackingNumber: order.trackingNumber,
          trackingUrl: order.trackingUrl,
        }
      : null,
    lines: await Promise.all(lines.map(async l => ({
      id: l.id,
      name: l.name,
      description: l.description,
      quantity: l.quantity,
      total: money(l.totalMinor),
      download: paid && l.isDigital
        ? { url: await downloadLink(event, siteId, l.id), ...downloadState(l, order.paidAt!, shop) }
        : null,
    }))),
  }
}
