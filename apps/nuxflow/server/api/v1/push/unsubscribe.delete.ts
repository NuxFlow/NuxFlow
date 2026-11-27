import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { requireSiteUser } from '../../../utils/permissions'
import { useDb } from '../../../utils/db'
import { pushSubscriptions, visitorPushSubscriptions } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { requireSiteId } from '../../../utils/site-context'

const bodySchema = z.object({
  endpoint: z.string().url(),
})

export default defineEventHandler(async (event) => {
  const siteId = requireSiteId(event)
  const body = await parseBody(event, bodySchema)
  const db = useDb(event)

  const userId = await requireSiteUser(event).then(r => r.userId).catch(() => null)

  if (userId) {
    await db.delete(pushSubscriptions)
      .where(and(
        eq(pushSubscriptions.userId, userId),
        eq(pushSubscriptions.siteId, siteId),
        eq(pushSubscriptions.endpoint, body.endpoint),
      ))
  }

  await db.delete(visitorPushSubscriptions)
    .where(and(
      eq(visitorPushSubscriptions.siteId, siteId),
      eq(visitorPushSubscriptions.endpoint, body.endpoint),
    ))

  return noContent(event)
})
