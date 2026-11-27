import { defineEventHandler } from 'h3'
import { useDb } from '../../../utils/db'
import { requireRole, roleAtLeast } from '../../../utils/permissions'
import { apiKeys } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { requireSiteId } from '../../../utils/site-context'
import type { ApiKeySummary } from '../../../../shared/lib/site-admin-types'

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const isAdmin = roleAtLeast(role, 'admin')
  const keys = await db.query.apiKeys.findMany({
    where: isAdmin
      ? eq(apiKeys.siteId, siteId)
      : and(eq(apiKeys.siteId, siteId), eq(apiKeys.userId, userId)),
    columns: { id: true, name: true, scopes: true, lastUsedAt: true, expiresAt: true, createdAt: true },
    // Who it belongs to: a key acts as its owner, with their role.
    with: { user: { columns: { name: true, email: true } } },
    limit: 1000,
  })
  return {
    apiKeys: keys.map(({ user, ...k }) => ({ ...k, ownerName: user?.name ?? null, ownerEmail: user?.email ?? null })) satisfies ApiKeySummary[],
  }
})
