import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { requireRole } from '../../../utils/permissions'
import { writeAuditLog } from '../../../utils/audit'
import { refundOrder, resendOrderReceipt, resetOrderDownloads, saveOrderNote } from '../../../utils/order-admin'

const bodySchema = z.discriminatedUnion('action', [
  // Money back, all of what's left (no amount) or part of it, in minor units.
  z.object({
    action: z.literal('refund'),
    id: z.string().min(1).max(64),
    amountMinor: z.number().int().min(1).optional(),
    reason: z.string().trim().max(500).optional(),
    // A full refund only: put its posted goods back in stock.
    restock: z.boolean().optional(),
  }),
  // Internal staff note on an order.
  z.object({
    action: z.literal('save-note'),
    id: z.string().min(1).max(64),
    note: z.string().max(2000).nullable(),
  }),
  // Resends the customer's receipt email.
  z.object({
    action: z.literal('resend-receipt'),
    id: z.string().min(1).max(64),
  }),
  // Resets download counts on digital lines so the customer can download again.
  z.object({
    action: z.literal('reset-downloads'),
    id: z.string().min(1).max(64),
    lineId: z.string().min(1).max(64).optional(),
  }),
])

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const body = await parseBody(event, bodySchema)

  if (body.action === 'save-note') {
    const order = await saveOrderNote(event, body.id, body.note)
    await writeAuditLog(event, userId, { action: 'update', resource: 'order', resourceId: order.id, after: { hasNote: Boolean(order.notes) } })
    return { order }
  }

  if (body.action === 'resend-receipt') {
    const order = await resendOrderReceipt(event, body.id)
    await writeAuditLog(event, userId, { action: 'resend_receipt', resource: 'order', resourceId: order.id, after: { email: order.email } })
    return { sent: true }
  }

  if (body.action === 'reset-downloads') {
    const result = await resetOrderDownloads(event, body.id, body.lineId)
    await writeAuditLog(event, userId, { action: 'reset_downloads', resource: 'order', resourceId: body.id, after: { lineId: body.lineId ?? 'all', ...result } })
    return result
  }

  const order = await refundOrder(event, body.id, { amountMinor: body.amountMinor, reason: body.reason, userId, restock: body.restock })
  await writeAuditLog(event, userId, {
    action: 'refund',
    resource: 'order',
    resourceId: order.id,
    after: { amountMinor: body.amountMinor ?? 'remaining', refundedMinor: order.refundedMinor, status: order.status, restocked: order.restocked },
  })
  return { order }
})
