import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { requireSiteUser } from '../../../utils/permissions'
import { useDb } from '../../../utils/db'
import { pushSubscriptions, visitorPushSubscriptions } from '@nuxflow/db/schema'
import { and, eq, count } from 'drizzle-orm'
import { requireSiteId } from '../../../utils/site-context'

const querySchema = z.object({
  endpoint: z.string().url().max(2048).optional(),
})

export default defineEventHandler(async (event) => {
  const siteId = requireSiteId(event)
  const { endpoint } = await parseQuery(event, querySchema)
  const db = useDb(event)

  const userId = await requireSiteUser(event).then(r => r.userId).catch(() => null)

  if (userId) {
    const [row] = await db
      .select({ n: count() })
      .from(pushSubscriptions)
      .where(and(
        eq(pushSubscriptions.userId, userId),
        eq(pushSubscriptions.siteId, siteId),
        endpoint ? eq(pushSubscriptions.endpoint, endpoint) : undefined,
      ))
    if ((row?.n ?? 0) > 0) return { subscribed: true }
  }

  if (endpoint) {
    const [vRow] = await db
      .select({ n: count() })
      .from(visitorPushSubscriptions)
      .where(and(
        eq(visitorPushSubscriptions.siteId, siteId),
        eq(visitorPushSubscriptions.endpoint, endpoint),
      ))
    return { subscribed: (vRow?.n ?? 0) > 0 }
  }

  return { subscribed: false }
})
