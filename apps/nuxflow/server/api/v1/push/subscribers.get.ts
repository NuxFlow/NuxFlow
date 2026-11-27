import { defineEventHandler } from 'h3'
import { requireRole } from '../../../utils/permissions'
import { useDb } from '../../../utils/db'
import { pushSubscriptions, visitorPushSubscriptions } from '@nuxflow/db/schema'
import { eq, count } from 'drizzle-orm'
import { requireSiteId } from '../../../utils/site-context'

export default defineEventHandler(async (event) => {
  await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const db = useDb(event)

  const [[memberRow], [visitorRow]] = await Promise.all([
    db.select({ n: count() }).from(pushSubscriptions).where(eq(pushSubscriptions.siteId, siteId)),
    db.select({ n: count() }).from(visitorPushSubscriptions).where(eq(visitorPushSubscriptions.siteId, siteId)),
  ])

  const memberCount = memberRow?.n ?? 0
  const visitorCount = visitorRow?.n ?? 0
  return { count: memberCount + visitorCount, memberCount, visitorCount }
})
