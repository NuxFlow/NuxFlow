import { defineEventHandler, setHeader } from 'h3'
import { z } from 'zod'
import { requireRole } from '../../../utils/permissions'
import { parsePagination } from '../../../utils/pagination'
import { getOrderDetail, listOrderCustomers, listOrders, ordersCsv, refundConsequences, requireOrdersAccess, salesSummary } from '../../../utils/order-admin'
import { writeAuditLog } from '../../../utils/audit'
import type { AdminCustomerList, AdminOrderDetail, AdminOrderList, AdminSalesSummary } from '../../../../shared/lib/shop-types'

const querySchema = z.object({
  // One order, with its lines and refunds.
  id: z.string().min(1).max(64).optional(),
  view: z.enum(['orders', 'customers', 'summary']).default('orders'),
  // Summary: how far back, in days.
  days: z.coerce.number().int().refine(d => [7, 30, 90, 365].includes(d)).default(30),
  filter: z.enum(['sales', 'all', 'to-send', 'pending', 'paid', 'partially_refunded', 'refunded', 'expired', 'cancelled']).default('sales'),
  kind: z.enum(['product', 'booking', 'pass', 'tier', 'appointment']).optional(),
  // Part of a name or address, or an order number.
  search: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  // The list as a spreadsheet (same filter, kind and search; up to ORDER_EXPORT_LIMIT orders).
  format: z.enum(['json', 'csv']).default('json'),
})

// Admin → Orders. Customers' names and addresses, and the site's takings: admins only.
export default defineEventHandler(async (event) => {
  const { userId } = await requireOrdersAccess(event)
  const query = parseQuery(event, querySchema)
  if (query.format === 'csv') {
    const { csv, rows } = await ordersCsv(event, { filter: query.filter, kind: query.kind, search: query.search })
    await writeAuditLog(event, userId, { action: 'export', resource: 'order', after: { rows, filter: query.filter } })
    setHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setHeader(event, 'Content-Disposition', `attachment; filename="orders-${new Date().toISOString().slice(0, 10)}.csv"`)
    setHeader(event, 'Cache-Control', 'no-store')
    return csv
  }
  if (query.id) {
    const detail = await getOrderDetail(event, query.id)
    return { ...detail, refundNotes: refundConsequences(detail.lines) } satisfies AdminOrderDetail
  }
  if (query.view === 'summary') {
    // The shop's takings: admins only, even where editors handle orders.
    await requireRole(event, 'admin')
    return (await salesSummary(event, query.days)) satisfies AdminSalesSummary
  }
  if (query.view === 'customers') {
    return (await listOrderCustomers(event, query.search)) satisfies AdminCustomerList
  }
  const { page, perPage, offset } = parsePagination(query, 50, 200)
  const result = await listOrders(event, { filter: query.filter, kind: query.kind, search: query.search, limit: perPage, offset })
  return { ...result, page, perPage } satisfies AdminOrderList
})
