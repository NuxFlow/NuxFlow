import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { parseBody } from '../../../utils/validate'
import { writeAuditLog } from '../../../utils/audit'
import {
  encryptWebhookSecret,
  generateWebhookSecret,
  readOutgoingWebhooks,
  toWebhookSummary,
  validateWebhookUrl,
  webhookOwnHosts,
  writeOutgoingWebhooks,
} from '../../../utils/outgoing-webhooks'
import { isPluginHookEvent, type PluginHookEvent } from '../../../../shared/lib/plugin-permissions'

const bodySchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  url: z.string().trim().url().max(2048).optional(),
  events: z.array(z.string().refine(isPluginHookEvent, 'Unknown webhook event')).min(1).max(50).optional(),
  enabled: z.boolean().optional(),
  rotateSecret: z.boolean().optional(),
})

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const body = await parseBody(event, bodySchema)

  if (body.url !== undefined) {
    const urlProblem = validateWebhookUrl(body.url, webhookOwnHosts(event))
    if (urlProblem) throw validationError(urlProblem)
  }

  const db = useDb(event)
  const existing = await readOutgoingWebhooks(db, siteId)
  const idx = existing.findIndex(w => w.id === id)
  if (idx === -1) throw notFound('Webhook not found')

  const before = existing[idx]!
  let rotatedSecret: string | undefined
  let secretEncrypted = before.secretEncrypted
  if (body.rotateSecret) {
    rotatedSecret = generateWebhookSecret()
    secretEncrypted = await encryptWebhookSecret(rotatedSecret)
  }

  const updated = {
    ...before,
    name: body.name ?? before.name,
    url: body.url ?? before.url,
    events: body.events ? ([...new Set(body.events)] as PluginHookEvent[]) : before.events,
    enabled: body.enabled ?? before.enabled,
    secretEncrypted,
  }

  const next = [...existing]
  next[idx] = updated
  await writeOutgoingWebhooks(db, siteId, next)

  await writeAuditLog(event, userId, {
    action: 'update',
    resource: 'outgoing_webhook',
    resourceId: id,
    before: { name: before.name, url: before.url, events: before.events, enabled: before.enabled },
    after: { name: updated.name, url: updated.url, events: updated.events, enabled: updated.enabled, rotatedSecret: Boolean(rotatedSecret) },
  })

  return {
    webhook: toWebhookSummary(updated),
    ...(rotatedSecret ? { secret: rotatedSecret } : {}),
  }
})
