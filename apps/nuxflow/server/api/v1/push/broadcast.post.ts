import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { requireRole } from '../../../utils/permissions'
import { broadcastPushToSite } from '../../../utils/webpush'
import { writeAuditLog } from '../../../utils/audit'

const bodySchema = z.object({
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(1000),
  url: z.union([
    z.string().max(2000).regex(/^\/(?![/\\])/, 'Use a path starting with / or a full URL'),
    z.string().url().max(2000).regex(/^https?:\/\//i, 'Use a path starting with / or a full URL'),
  ]).optional(),
  /** Continuation cursor returned by a previous batch for large subscriber lists. */
  cursor: z.string().max(128).nullable().optional(),
})

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const input = await parseBody(event, bodySchema)

  const result = await broadcastPushToSite(event, {
    title: input.title,
    body: input.body,
    url: input.url,
  }, { cursor: input.cursor })

  // Only log once on the initial batch (not every continuation page).
  if (!input.cursor) {
    await writeAuditLog(event, userId, {
      action: 'create',
      resource: 'push_broadcast',
      after: { title: input.title, body: input.body, url: input.url },
    })
  }

  return { sent: true, ...result }
})
