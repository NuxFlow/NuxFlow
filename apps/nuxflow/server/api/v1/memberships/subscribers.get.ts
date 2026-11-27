import { defineEventHandler, getQuery } from 'h3'
import { subscriptions, users, membershipTiers } from '@nuxflow/db/schema'
import { and, eq, desc, or, sql } from 'drizzle-orm'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { parsePagination } from '../../../utils/pagination'
import { paginate } from '@nuxflow/db/queries'
import { requireSiteId } from '../../../utils/site-context'

export default defineEventHandler(async (event) => {
  await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const query = getQuery(event)

  const { page, perPage, limit, offset } = parsePagination(query)
  // Find by name or email; filter by status (escaped LIKE — %, _ and \ are literal).
  const q = typeof query.q === 'string' ? query.q.trim().slice(0, 200) : ''
  const status = typeof query.status === 'string' && ['active', 'trialing', 'past_due', 'cancelled', 'unpaid'].includes(query.status) ? query.status : ''
  const pattern = q ? `%${q.replace(/[\\%_]/g, ch => `\\${ch}`)}%` : ''
  const where = and(
    eq(subscriptions.siteId, siteId),
    status ? eq(subscriptions.status, status as typeof subscriptions.$inferSelect.status) : undefined,
    pattern
      ? or(sql`${users.name} LIKE ${pattern} ESCAPE '\\'`, sql`${users.email} LIKE ${pattern} ESCAPE '\\'`)
      : undefined,
  )!

  const { items: subscribers, total } = await paginate(
    () => db.select({ total: sql<number>`count(*)` }).from(subscriptions).leftJoin(users, eq(subscriptions.userId, users.id)).where(where),
    () => db
      .select({
        id: subscriptions.id,
        provider: subscriptions.provider,
        providerSubscriptionId: subscriptions.providerSubscriptionId,
        status: subscriptions.status,
        currentPeriodEnd: subscriptions.currentPeriodEnd,
        cancelledAt: subscriptions.cancelledAt,
        createdAt: subscriptions.createdAt,
        userId: users.id,
        userName: users.name,
        userEmail: users.email,
        tierId: membershipTiers.id,
        tierName: membershipTiers.name,
      })
      .from(subscriptions)
      .leftJoin(users, eq(subscriptions.userId, users.id))
      .leftJoin(membershipTiers, eq(subscriptions.tierId, membershipTiers.id))
      .where(where)
      .orderBy(desc(subscriptions.createdAt))
      .limit(limit)
      .offset(offset),
  )

  return { subscribers, page, perPage, total }
})
