import { defineEventHandler, getRouterParam } from 'h3'
import { useDb } from '../../../utils/db'
import { requireRole, roleAtLeast } from '../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { getApiKeyByIdOrThrow } from '../../../utils/resource-queries'
import { apiKeys } from '@nuxflow/db/schema'
import { scopedById } from '../../../utils/db-helpers'
import { requireSiteId } from '../../../utils/site-context'

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const existing = await getApiKeyByIdOrThrow(db, siteId, id, 'API key not found', { id: true, userId: true, name: true, scopes: true })
  if (!roleAtLeast(role, 'admin') && existing.userId !== userId) {
    forbidden('You can only revoke your own API keys')
  }

  const keyDelete = db.delete(apiKeys).where(scopedById(apiKeys.id, id, apiKeys.siteId, siteId))

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'delete',
    resource: 'api_key',
    resourceId: id,
    before: existing,
  })

  await batchWithAudit(db, [keyDelete], auditInsert)

  return noContent(event)
})
