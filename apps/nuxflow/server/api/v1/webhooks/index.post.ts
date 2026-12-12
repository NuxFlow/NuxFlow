import { defineEventHandler, setResponseStatus } from 'h3'
import { z } from 'zod'
import { ulid } from 'ulid'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { requirePlanFeature } from '../../../utils/hosting-plans'
import { parseBody } from '../../../utils/validate'
import { writeAuditLog } from '../../../utils/audit'
import {
  encryptWebhookSecret,
  generateWebhookSecret,
  MAX_OUTGOING_WEBHOOKS,
  readOutgoingWebhooks,
  toWebhookSummary,
  validateWebhookUrl,
  webhookOwnHosts,
  writeOutgoingWebhooks,
  type StoredOutgoingWebhook,
} from '../../../utils/outgoing-webhooks'
import { isPluginHookEvent, type PluginHookEvent } from '../../../../shared/lib/plugin-permissions'
import type { OutgoingWebhookCreateResponse } from '../../../../shared/lib/webhook-types'

const bodySchema = z.object({
  name: z.string().trim().min(1).max(100),
  url: z.string().trim().url().max(2048),
  events: z.array(z.string().refine(isPluginHookEvent, 'Unknown webhook event')).min(1).max(50),
  enabled: z.boolean().default(true),
})

export default defineEventHandler(async (event): Promise<OutgoingWebhookCreateResponse> => {
  const { userId } = await requireRole(event, 'admin')
  await requirePlanFeature(event, 'developer')
  const siteId = requireSiteId(event)
  const body = await parseBody(event, bodySchema)

  const urlProblem = validateWebhookUrl(body.url, webhookOwnHosts(event))
  if (urlProblem) throw validationError(urlProblem)

  const db = useDb(event)
  const existing = await readOutgoingWebhooks(db, siteId)
  if (existing.length >= MAX_OUTGOING_WEBHOOKS) {
    throw validationError(`You can have at most ${MAX_OUTGOING_WEBHOOKS} outgoing webhooks per site.`)
  }

  const secret = generateWebhookSecret()
  const record: StoredOutgoingWebhook = {
    id: ulid(),
    name: body.name,
    url: body.url,
    events: [...new Set(body.events)] as PluginHookEvent[],
    enabled: body.enabled,
    secretEncrypted: await encryptWebhookSecret(secret),
    createdAt: new Date().toISOString(),
    lastDeliveryAt: null,
    lastStatus: null,
    lastError: null,
  }

  await writeOutgoingWebhooks(db, siteId, [...existing, record])
  await writeAuditLog(event, userId, {
    action: 'create',
    resource: 'outgoing_webhook',
    resourceId: record.id,
    after: { name: record.name, url: record.url, events: record.events, enabled: record.enabled },
  })

  setResponseStatus(event, 201)
  return { webhook: toWebhookSummary(record), secret }
})
