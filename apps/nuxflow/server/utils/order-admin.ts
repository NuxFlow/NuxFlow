import type { H3Event } from 'h3'
import { and, desc, eq, gte, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import type { AdminSalesSummary } from '../../shared/lib/shop-types'
import { orderLines, orderRefunds, orders, productVariants } from '@nuxflow/db/schema'
import { useDb } from './db'
import { requireRole } from './permissions'
import { getShopSettings } from './shop'
import { roleAtLeast, type Role } from '@nuxflow/db/roles'
import { IN_LIST_CHUNK, containsText } from './db-helpers'
import { chunk } from '../../shared/lib/array'
import { csvCell } from '../../shared/lib/csv'
import { currencyDecimals, fromMinorUnits } from '../../shared/lib/money'
import { requireSiteId } from './site-context'
import { applyRefundToRecords } from './booking-webhooks'
import { getOrderLines, PAID_STATUSES, refundPayment, type OrderLineKind, type OrderRow, type OrderStatus } from './orders'
import { restockOrder, sendOrderConfirmation, sendOrderSentEmail } from './shop-checkout'

/** Admin → Orders: the list, one order, and refunds from there. */

/**
 * Who may work on orders: admins, and editors when Admin → Shop says editors handle orders
 * (packing and posting without being a full admin). Refunds and the sales summary use
 * requireRole('admin') on top.
 */
export async function requireOrdersAccess(event: H3Event): Promise<{ userId: string; role: Role }> {
  const caller = await requireRole(event, 'editor')
  if (!(await canHandleOrders(event, caller.role))) forbidden('Only admins can see orders on this site.')
  return caller
}

/** requireOrdersAccess()'s rule without throwing, for GET /api/v1/users/me. */
export async function canHandleOrders(event: H3Event, role: Role | null | undefined): Promise<boolean> {
  if (roleAtLeast(role, 'admin')) return true
  return role === 'editor' && (await getShopSettings(event)).editorsHandleOrders
}

/** `to-send`: paid, with something to post or hand over, not yet marked sent or collected. */
export type OrderFilter = 'sales' | 'all' | 'to-send' | OrderStatus

export interface OrderListQuery {
  filter: OrderFilter
  kind?: OrderLineKind
  search?: string
  limit: number
  offset: number
}

export async function listOrders(event: H3Event, q: OrderListQuery) {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const conditions: (SQL | undefined)[] = [eq(orders.siteId, siteId)]
  if (q.filter === 'sales') conditions.push(inArray(orders.status, [...PAID_STATUSES]))
  else if (q.filter === 'to-send') {
    conditions.push(
      inArray(orders.status, ['paid', 'partially_refunded']),
      isNull(orders.fulfilledAt),
      sql`exists (select 1 from ${orderLines} where ${orderLines.orderId} = ${orders.id} and ${orderLines.siteId} = ${siteId} and ${orderLines.kind} = 'product' and ${orderLines.isDigital} = 0)`,
    )
  }
  else if (q.filter !== 'all') conditions.push(eq(orders.status, q.filter))
  if (q.kind) {
    conditions.push(sql`exists (select 1 from ${orderLines} where ${orderLines.orderId} = ${orders.id} and ${orderLines.siteId} = ${siteId} and ${orderLines.kind} = ${q.kind})`)
  }
  const term = q.search?.trim()
  if (term) {
    const asNumber = /^#?\d+$/.test(term) ? Number(term.replace('#', '')) : null
    conditions.push(or(containsText([orders.email, orders.name], term), asNumber !== null ? eq(orders.number, asNumber) : undefined))
  }
  const where = and(...conditions)
  const [rows, [{ total } = { total: 0 }]] = await Promise.all([
    db.select().from(orders).where(where).orderBy(desc(orders.createdAt), desc(orders.id)).limit(q.limit).offset(q.offset),
    db.select({ total: sql<number>`count(*)` }).from(orders).where(where),
  ])
  // In parts: D1 takes at most 100 bound values a statement, and a page can hold 200 orders.
  const lines = (await Promise.all(chunk(rows.map(r => r.id), IN_LIST_CHUNK).map(ids =>
    db.select({ orderId: orderLines.orderId, kind: orderLines.kind, name: orderLines.name, quantity: orderLines.quantity, isDigital: orderLines.isDigital })
      .from(orderLines)
      .where(and(eq(orderLines.siteId, siteId), inArray(orderLines.orderId, ids)))
      .orderBy(orderLines.sortOrder),
  ))).flat()
  return {
    total: Number(total),
    orders: rows.map(order => ({
      ...order,
      lines: lines.filter(l => l.orderId === order.id).map(({ kind, name, quantity, isDigital }) => ({ kind, name, quantity, isDigital })),
    })),
  }
}

export async function getOrderDetail(event: H3Event, id: string) {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const order = await db.query.orders.findFirst({ where: and(eq(orders.id, id), eq(orders.siteId, siteId)) })
  if (!order) notFound('That order was not found.')
  const [lines, refunds] = await Promise.all([
    getOrderLines(db, siteId, id),
    db.query.orderRefunds.findMany({
      where: and(eq(orderRefunds.orderId, id), eq(orderRefunds.siteId, siteId)),
      orderBy: (r, { asc }) => [asc(r.createdAt)],
    }),
  ])
  const ours = refunds.reduce((sum, r) => sum + r.amountMinor, 0)
  // Refunded in Stripe's dashboard, so there's no row of ours for it.
  const refundedElsewhereMinor = Math.max(0, order.refundedMinor - ours)
  // The variants' SKUs, for the packing slip (QA GAP-015). A product line's ref_id is its
  // variant; a deleted variant simply has none.
  const variantIds = [...new Set(lines.filter(l => l.kind === 'product' && l.refId).map(l => l.refId!))]
  const skuById = new Map<string, string | null>()
  for (const ids of chunk(variantIds, IN_LIST_CHUNK)) {
    const rows = await db.select({ id: productVariants.id, sku: productVariants.sku }).from(productVariants)
      .where(and(eq(productVariants.siteId, siteId), inArray(productVariants.id, ids)))
    for (const r of rows) skuById.set(r.id, r.sku)
  }
  const withSku = lines.map(l => ({ ...l, sku: l.kind === 'product' && l.refId ? skuById.get(l.refId) ?? null : null }))
  return { order, lines: withSku, refunds, refundedElsewhereMinor }
}

/** What a full refund of this order ends, for the warning beside the button. */
export function refundConsequences(lines: { kind: OrderLineKind }[]): string[] {
  const kinds = new Set(lines.map(l => l.kind))
  const notes: string[] = []
  if (kinds.has('booking')) notes.push('A full refund cancels the booking and frees the place.')
  if (kinds.has('pass')) notes.push('A full refund stops the class pass, so no more credits can be spent.')
  if (kinds.has('tier')) notes.push('A full refund ends the membership access it bought.')
  if (kinds.has('appointment')) notes.push('A full refund cancels the appointment and frees the time.')
  return notes
}

/**
 * A refund from the Orders page, of the whole of what's left or part of it. What the order
 * bought follows, exactly as for a refund made in Stripe's dashboard. With `restock`, a full
 * refund also puts its posted goods back in stock (left off when they weren't sent back).
 */
export async function refundOrder(event: H3Event, id: string, opts: { amountMinor?: number; reason?: string; userId: string; restock?: boolean }): Promise<OrderRow & { restocked: number }> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const order = await db.query.orders.findFirst({ where: and(eq(orders.id, id), eq(orders.siteId, siteId)) })
  if (!order) notFound('That order was not found.')
  if (order.status !== 'paid' && order.status !== 'partially_refunded') conflict('Only a paid order can be refunded.')
  if (!order.stripePaymentIntentId) conflict('This order has no card payment to refund.')
  const left = order.totalMinor - order.refundedMinor
  if (left <= 0) conflict('This order has already been refunded in full.')
  const amount = opts.amountMinor ?? left
  if (amount <= 0 || amount > left) validationError('The refund can\'t be more than what\'s left of the payment.')

  try {
    await refundPayment(event, {
      paymentIntentId: order.stripePaymentIntentId,
      amountMinor: amount,
      currency: order.currency,
      // The amount already refunded is in the key, so a second, separate partial refund of the
      // same amount isn't mistaken for a double click on the first.
      idempotencyKey: `order-refund-${order.id}-${order.refundedMinor}-${amount}`,
      reason: opts.reason || undefined,
      createdBy: opts.userId,
    })
  }
  catch (err) {
    console.error('[orders] Refund failed:', err)
    httpError({ status: 502, message: err instanceof Error ? `Stripe refused the refund: ${err.message}` : 'Stripe refused the refund.' })
  }
  const after = await db.query.orders.findFirst({ where: and(eq(orders.id, id), eq(orders.siteId, siteId)) })
  const refundedMinor = Math.max(after?.refundedMinor ?? 0, order.refundedMinor + amount)
  await applyRefundToRecords(event, order.stripePaymentIntentId, { refundedMinor, paymentMinor: order.totalMinor, currency: order.currency })
  // Only a full refund: a part refund doesn't say which items came back.
  const restocked = opts.restock && amount === left ? await restockOrder(event, id) : 0
  return { ...(after ?? order), restocked }
}

/** Saves an internal staff note on an order (blank clears it). */
export async function saveOrderNote(event: H3Event, id: string, note: string | null): Promise<OrderRow> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const trimmed = note?.trim() || null
  const [updated] = await db.update(orders)
    .set({ notes: trimmed, updatedAt: new Date().toISOString() })
    .where(and(eq(orders.id, id), eq(orders.siteId, siteId)))
    .returning()
  if (!updated) notFound('That order was not found.')
  return updated
}

/** Resets download count(s) to 0 on digital lines of a paid order. */
export async function resetOrderDownloads(event: H3Event, id: string, lineId?: string): Promise<{ reset: number }> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const order = await db.query.orders.findFirst({ where: and(eq(orders.id, id), eq(orders.siteId, siteId)), columns: { id: true } })
  if (!order) notFound('That order was not found.')
  const rows = await db.update(orderLines)
    .set({ downloads: 0 })
    .where(and(
      eq(orderLines.siteId, siteId),
      eq(orderLines.orderId, id),
      eq(orderLines.isDigital, true),
      lineId ? eq(orderLines.id, lineId) : undefined,
    ))
    .returning({ id: orderLines.id })
  return { reset: rows.length }
}

/** Resends the order confirmation / receipt email to the customer. */
export async function resendOrderReceipt(event: H3Event, id: string): Promise<OrderRow> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const order = await db.query.orders.findFirst({ where: and(eq(orders.id, id), eq(orders.siteId, siteId)) })
  if (!order) notFound('That order was not found.')
  if (!PAID_STATUSES.includes(order.status as typeof PAID_STATUSES[number])) conflict('Only paid orders have a receipt to resend.')
  if (!order.email) validationError('This order has no customer email address.')
  await sendOrderConfirmation(event, order)
  return order
}

/**
 * Marks a paid order with something to post (or collect) as sent (or collected), with the
 * courier's tracking details, and optionally emails the customer that it's on its way.
 * Marking it again updates the tracking. Returns whether the email went.
 */
export async function markOrderFulfilled(
  event: H3Event,
  id: string,
  opts: { trackingNumber?: string | null; trackingUrl?: string | null; notify?: boolean },
): Promise<{ order: OrderRow; emailed: boolean; emailError?: string }> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const order = await db.query.orders.findFirst({ where: and(eq(orders.id, id), eq(orders.siteId, siteId)) })
  if (!order) notFound('That order was not found.')
  if (order.status !== 'paid' && order.status !== 'partially_refunded') conflict('Only a paid order can be marked as sent.')
  const lines = await getOrderLines(db, siteId, id)
  if (!lines.some(l => l.kind === 'product' && !l.isDigital)) conflict('This order has nothing to post or collect.')
  const collect = order.fulfilment === 'collect'
  const [updated] = await db.update(orders)
    .set({
      fulfilledAt: order.fulfilledAt ?? new Date().toISOString(),
      // Collected orders have no courier.
      trackingNumber: collect ? null : opts.trackingNumber?.trim() || null,
      trackingUrl: collect ? null : opts.trackingUrl?.trim() || null,
      updatedAt: new Date().toISOString(),
    })
    .where(and(eq(orders.id, id), eq(orders.siteId, siteId)))
    .returning()
  if (!updated) notFound('That order was not found.')
  if (!opts.notify || collect || !updated.email) return { order: updated, emailed: false }
  try {
    await sendOrderSentEmail(event, updated)
    return { order: updated, emailed: true }
  }
  catch (err) {
    console.error('[orders] "On its way" email failed:', err)
    return { order: updated, emailed: false, emailError: err instanceof Error ? err.message : 'The email could not be sent.' }
  }
}

/** Undoes "Mark as sent/collected", clearing the tracking details. No email. */
export async function unmarkOrderFulfilled(event: H3Event, id: string): Promise<OrderRow> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const [updated] = await db.update(orders)
    .set({ fulfilledAt: null, trackingNumber: null, trackingUrl: null, updatedAt: new Date().toISOString() })
    .where(and(eq(orders.id, id), eq(orders.siteId, siteId)))
    .returning()
  if (!updated) notFound('That order was not found.')
  return updated
}

/**
 * Admin → Orders → Summary: what was taken over the last `days` days (by when it was paid),
 * per currency, net of refunds, against the same length of time before; and what sold most.
 */
export async function salesSummary(event: H3Event, days: number, now = new Date()): Promise<AdminSalesSummary> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const since = new Date(now.getTime() - days * 86_400_000).toISOString()
  const before = new Date(now.getTime() - 2 * days * 86_400_000).toISOString()
  const paid = inArray(orders.status, [...PAID_STATUSES])
  const period = (from: string, to: string) => db.select({
    currency: orders.currency,
    orders: sql<number>`count(*)`,
    grossMinor: sql<number>`coalesce(sum(${orders.totalMinor}), 0)`,
    refundedMinor: sql<number>`coalesce(sum(${orders.refundedMinor}), 0)`,
  })
    .from(orders)
    .where(and(eq(orders.siteId, siteId), paid, gte(orders.paidAt, from), lt(orders.paidAt, to)))
    .groupBy(orders.currency)
  const [current, previous, sellers] = await Promise.all([
    period(since, now.toISOString()),
    period(before, since),
    db.select({
      name: orderLines.name,
      kind: orderLines.kind,
      currency: orders.currency,
      quantity: sql<number>`sum(${orderLines.quantity})`,
      totalMinor: sql<number>`sum(${orderLines.totalMinor})`,
    })
      .from(orderLines)
      .innerJoin(orders, and(eq(orders.id, orderLines.orderId), eq(orders.siteId, siteId)))
      .where(and(eq(orderLines.siteId, siteId), paid, gte(orders.paidAt, since), lt(orders.paidAt, now.toISOString())))
      .groupBy(orderLines.kind, orderLines.refId, orderLines.name, orders.currency)
      .orderBy(sql`sum(${orderLines.quantity}) desc`, sql`sum(${orderLines.totalMinor}) desc`)
      .limit(10),
  ])
  const currencies = [...new Set([...current, ...previous].map(r => r.currency))]
  const totals = currencies.map((currency) => {
    const c = current.find(r => r.currency === currency)
    const p = previous.find(r => r.currency === currency)
    const count = Number(c?.orders ?? 0)
    const gross = Number(c?.grossMinor ?? 0)
    const refunded = Number(c?.refundedMinor ?? 0)
    return {
      currency,
      orders: count,
      grossMinor: gross,
      refundedMinor: refunded,
      netMinor: gross - refunded,
      averageMinor: count ? Math.round(gross / count) : 0,
      previousNetMinor: Number(p?.grossMinor ?? 0) - Number(p?.refundedMinor ?? 0),
      previousOrders: Number(p?.orders ?? 0),
    }
  }).sort((a, b) => b.orders - a.orders)
  return {
    days,
    totals,
    bestSellers: sellers.map(s => ({ ...s, quantity: Number(s.quantity), totalMinor: Number(s.totalMinor) })),
  }
}

/** The most orders one CSV export holds. */
export const ORDER_EXPORT_LIMIT = 5000

/**
 * Admin → Orders → Download CSV: the orders the list is showing (same filter, kind and
 * search), newest first, one row per order, amounts as decimals in the order's currency.
 */
export async function ordersCsv(event: H3Event, q: Omit<OrderListQuery, 'limit' | 'offset'>): Promise<{ csv: string; rows: number }> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const { orders: rows } = await listOrders(event, { ...q, limit: ORDER_EXPORT_LIMIT, offset: 0 })
  const ids = rows.map(r => r.id)
  const lines: { orderId: string; name: string; description: string | null; quantity: number }[] = []
  for (const part of chunk(ids, IN_LIST_CHUNK)) {
    lines.push(...await db.select({ orderId: orderLines.orderId, name: orderLines.name, description: orderLines.description, quantity: orderLines.quantity })
      .from(orderLines)
      .where(and(eq(orderLines.siteId, siteId), inArray(orderLines.orderId, part)))
      .orderBy(orderLines.sortOrder))
  }
  const amount = (minor: number, currency: string) => fromMinorUnits(minor, currency).toFixed(currencyDecimals(currency))
  const header = ['order', 'status', 'paid_at', 'created_at', 'name', 'email', 'phone', 'items', 'currency', 'subtotal', 'discount', 'discount_code', 'delivery', 'tax', 'total', 'refunded', 'fulfilment', 'delivery_method', 'collect_at', 'ship_name', 'ship_line1', 'ship_line2', 'ship_city', 'ship_region', 'ship_postcode', 'ship_country', 'sent_at', 'tracking_number', 'tracking_url', 'customer_note']
  const body = rows.map((o) => {
    const items = lines.filter(l => l.orderId === o.id).map(l => `${l.quantity} x ${l.name}${l.description ? ` (${l.description})` : ''}`).join('; ')
    const a = o.shippingAddress
    return [
      String(o.number), o.status, o.paidAt, o.createdAt, o.name, o.email, o.phone, items, o.currency,
      amount(o.subtotalMinor, o.currency), amount(o.discountMinor, o.currency), o.discountCode, amount(o.shippingMinor, o.currency),
      amount(o.taxMinor, o.currency), amount(o.totalMinor, o.currency), amount(o.refundedMinor, o.currency),
      o.fulfilment, o.deliveryMethod, o.collectAt, a?.name, a?.line1, a?.line2, a?.city, a?.state, a?.postalCode, a?.country,
      o.fulfilledAt, o.trackingNumber, o.trackingUrl, o.customerNote,
    ].map(v => csvCell(v ?? null)).join(',')
  })
  return { csv: `${header.join(',')}\r\n${body.map(l => `${l}\r\n`).join('')}`, rows: rows.length }
}

/** Customer list aggregated from paid orders on this site. */
export async function listOrderCustomers(event: H3Event, search?: string) {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const conditions: (SQL | undefined)[] = [
    eq(orders.siteId, siteId),
    inArray(orders.status, [...PAID_STATUSES]),
    sql`${orders.email} != ''`,
  ]
  conditions.push(containsText([orders.email, orders.name], search))
  const rows = await db.select({
    email: orders.email,
    name: orders.name,
    currency: orders.currency,
    totalMinor: orders.totalMinor,
    refundedMinor: orders.refundedMinor,
    paidAt: orders.paidAt,
    createdAt: orders.createdAt,
  })
    .from(orders)
    .where(and(...conditions))
    .orderBy(desc(orders.paidAt), desc(orders.createdAt))
    .limit(5000)

  const byEmail = new Map<string, {
    email: string
    name: string
    orderCount: number
    totalMinor: number
    currency: string
    lastOrderAt: string
  }>()
  for (const r of rows) {
    // Per currency too: a shop that changed currency can't add pence to cents.
    const email = r.email.trim().toLowerCase()
    const key = `${email}|${r.currency}`
    const when = r.paidAt ?? r.createdAt
    const net = Math.max(0, r.totalMinor - r.refundedMinor)
    const existing = byEmail.get(key)
    if (!existing) {
      byEmail.set(key, { email, name: r.name, orderCount: 1, totalMinor: net, currency: r.currency, lastOrderAt: when })
    } else {
      existing.orderCount++
      existing.totalMinor += net
      if (!existing.name && r.name) existing.name = r.name
    }
  }
  const customers = [...byEmail.values()]
  return { customers, total: customers.length }
}
