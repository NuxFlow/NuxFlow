import { defineEventHandler, getRouterParam } from 'h3'
import { useDb } from '../../../../utils/db'
import { requireSiteUser } from '../../../../utils/permissions'
import { notifications } from '@nuxflow/db/schema'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { requireSiteId } from '../../../../utils/site-context'

export default defineEventHandler(async (event) => {
  const { userId } = await requireSiteUser(event)
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  // userId alone isn't enough scoping here — user accounts are global across this
  // multi-tenant install, so a user who belongs to Site A and Site B could otherwise mark a
  // Site A notification read via a request made against Site B's domain, since ULIDs are
  // guessable/enumerable by design (monotonic, time-based). The list route already scopes
  // by both; this route needs to match it.
  // `all` = the bell's "Mark all read": every unread one of this user's on this site.
  const which = id === 'all' ? isNull(notifications.readAt) : eq(notifications.id, id)
  await db.update(notifications)
    .set({ readAt: sql`(datetime('now'))` })
    .where(and(which, eq(notifications.userId, userId), eq(notifications.siteId, siteId)))

  return { success: true }
})
