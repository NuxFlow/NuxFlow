import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { subscriptions, users, membershipTiers } from '@nuxflow/db/schema'
import { and, eq, desc, sql } from 'drizzle-orm'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { parsePagination } from '../../../utils/pagination'
import { paginate } from '@nuxflow/db/queries'
import { requireSiteId } from '../../../utils/site-context'
import { containsText } from '../../../utils/db-helpers'
import { parseQuery } from '../../../utils/validate'

// A value that doesn't fit is ignored (an old bookmark), not refused.
const querySchema = z.looseObject({
  q: z.string().trim().max(200).optional().catch(undefined),
  status: z.enum(subscriptions.status.enumValues).optional().catch(undefined),
})

export default defineEventHandler(async (event) => {
  await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const query = parseQuery(event, querySchema)

  const { page, perPage, limit, offset } = parsePagination(query)
  // Find by name or email (%, _ and \ are literal); filter by status.
  const where = and(
    eq(subscriptions.siteId, siteId),
    query.status ? eq(subscriptions.status, query.status) : undefined,
    containsText([users.name, users.email], query.q),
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
