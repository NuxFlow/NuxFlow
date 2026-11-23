import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { apiKeys } from '@nuxflow/db/schema'
import { eq } from 'drizzle-orm'
import { requireSiteId } from '../../../utils/site-context'
import type { ApiKeySummary } from '../../../../shared/lib/site-admin-types'

export default defineEventHandler(async (event) => {
  await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const keys = await db.query.apiKeys.findMany({
    where: eq(apiKeys.siteId, siteId),
    columns: { id: true, name: true, scopes: true, lastUsedAt: true, expiresAt: true, createdAt: true },
    // Who it belongs to: a key acts as its owner, with their role.
    with: { user: { columns: { name: true, email: true } } },
    limit: 1000,
  })
  return {
    apiKeys: keys.map(({ user, ...k }) => ({ ...k, ownerName: user?.name ?? null, ownerEmail: user?.email ?? null })) satisfies ApiKeySummary[],
  }
})
