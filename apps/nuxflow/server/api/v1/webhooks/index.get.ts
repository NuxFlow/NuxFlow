import { defineEventHandler } from 'h3'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { readOutgoingWebhooks, toWebhookSummary } from '../../../utils/outgoing-webhooks'
import { PLUGIN_HOOK_EVENTS, type PluginHookEvent } from '../../../../shared/lib/plugin-permissions'
import type { OutgoingWebhooksResponse } from '../../../../shared/lib/webhook-types'

export default defineEventHandler(async (event): Promise<OutgoingWebhooksResponse> => {
  await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const webhooks = await readOutgoingWebhooks(useDb(event), siteId)
  return {
    webhooks: webhooks.map(toWebhookSummary),
    events: (Object.entries(PLUGIN_HOOK_EVENTS) as Array<[PluginHookEvent, string]>).map(([key, description]) => ({
      key,
      description,
    })),
  }
})
