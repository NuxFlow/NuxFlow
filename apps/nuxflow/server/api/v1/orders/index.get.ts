import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { requireRole } from '../../../utils/permissions'
import { parsePagination } from '../../../utils/pagination'
import { getOrderDetail, listOrderCustomers, listOrders, refundConsequences } from '../../../utils/order-admin'
import type { AdminCustomerList, AdminOrderDetail, AdminOrderList } from '../../../../shared/lib/shop-types'

const querySchema = z.object({
  // One order, with its lines and refunds.
  id: z.string().min(1).max(64).optional(),
  view: z.enum(['orders', 'customers']).default('orders'),
  filter: z.enum(['sales', 'all', 'to-send', 'pending', 'paid', 'partially_refunded', 'refunded', 'expired', 'cancelled']).default('sales'),
  kind: z.enum(['product', 'booking', 'pass', 'tier', 'appointment']).optional(),
  // Part of a name or address, or an order number.
  search: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
})

// Admin → Orders. Customers' names and addresses, and the site's takings: admins only.
export default defineEventHandler(async (event) => {
  await requireRole(event, 'admin')
  const query = parseQuery(event, querySchema)
  if (query.id) {
    const detail = await getOrderDetail(event, query.id)
    return { ...detail, refundNotes: refundConsequences(detail.lines) } satisfies AdminOrderDetail
  }
  if (query.view === 'customers') {
    return (await listOrderCustomers(event, query.search)) satisfies AdminCustomerList
  }
  const { page, perPage, offset } = parsePagination(query, 50, 200)
  const result = await listOrders(event, { filter: query.filter, kind: query.kind, search: query.search, limit: perPage, offset })
  return { ...result, page, perPage } satisfies AdminOrderList
})
