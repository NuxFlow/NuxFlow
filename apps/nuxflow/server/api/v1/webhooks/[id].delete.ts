import { defineEventHandler, getRouterParam } from 'h3'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { writeAuditLog } from '../../../utils/audit'
import { readOutgoingWebhooks, writeOutgoingWebhooks } from '../../../utils/outgoing-webhooks'

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const db = useDb(event)
  const existing = await readOutgoingWebhooks(db, siteId)
  const target = existing.find(w => w.id === id)
  if (!target) throw notFound('Webhook not found')

  await writeOutgoingWebhooks(db, siteId, existing.filter(w => w.id !== id))
  await writeAuditLog(event, userId, {
    action: 'delete',
    resource: 'outgoing_webhook',
    resourceId: id,
    before: { name: target.name, url: target.url, events: target.events },
  })

  return noContent(event)
})
