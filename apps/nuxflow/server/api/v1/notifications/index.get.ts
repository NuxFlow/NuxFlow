import { defineEventHandler } from 'h3'
import { useDb } from '../../../utils/db'
import { requireSiteUser } from '../../../utils/permissions'
import { notifications } from '@nuxflow/db/schema'
import { and, count, desc, eq, isNull } from 'drizzle-orm'
import { requireSiteId } from '../../../utils/site-context'

export default defineEventHandler(async (event) => {
  const { userId } = await requireSiteUser(event)
  const db = useDb(event)
  const siteId = requireSiteId(event)

  const mine = and(eq(notifications.userId, userId), eq(notifications.siteId, siteId))
  const [items, [unread]] = await Promise.all([
    db.query.notifications.findMany({
      where: mine,
      orderBy: [desc(notifications.createdAt)],
      limit: 30,
      columns: { id: true, type: true, title: true, body: true, data: true, readAt: true, createdAt: true },
    }),
    // Counted over all of them, not just the 30 shown.
    db.select({ n: count() }).from(notifications).where(and(mine, isNull(notifications.readAt))),
  ])

  return { notifications: items, unreadCount: unread?.n ?? 0 }
})
