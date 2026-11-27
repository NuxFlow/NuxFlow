import { defineEventHandler, getRouterParam } from 'h3'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { requireSiteId } from '../../../../utils/site-context'
import { sendTestWebhook } from '../../../../utils/outgoing-webhooks'

export default defineEventHandler(async (event) => {
  await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const result = await sendTestWebhook(useDb(event), siteId, id)
  if (!result) throw notFound('Webhook not found')
  return result
})
