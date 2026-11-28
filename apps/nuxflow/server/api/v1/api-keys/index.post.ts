import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { sha256Hex } from '../../../utils/buffer'
import { useDb } from '../../../utils/db'
import { requireRole, API_KEY_SCOPES, allowedApiKeyScopesForRole } from '../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { created } from '../../../utils/response'
import { apiKeys } from '@nuxflow/db/schema'
import { ulid } from 'ulid'
import { alertInBackground } from '../../../utils/security-alerts'
import { randomToken } from '../../../../shared/lib/base64'
import { requireSiteId } from '../../../utils/site-context'
import { requirePlanFeature } from '../../../utils/hosting-plans'

const bodySchema = z.object({
  name: z.string().min(1).max(100),
  // Restricted to the scopes 03.api-key-auth.ts/mcp.ts actually enforce — an arbitrary
  // free-text scope string used to be accepted and stored but could never mean anything.
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1).default(['read:content']),
  expiresAt: z.string().datetime().optional(),
})

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  await requirePlanFeature(event, 'developer')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const body = await parseBody(event, bodySchema)

  const allowed = new Set(allowedApiKeyScopesForRole(role))
  const disallowed = body.scopes.filter(s => !allowed.has(s))
  if (disallowed.length > 0) {
    forbidden(`Your role cannot grant these scopes: ${disallowed.join(', ')}`)
  }

  // Generate a cryptographically random API key using Web Crypto API (Cloudflare Workers compatible)
  const rawKey = `nf_${randomToken()}`
  const keyHash = await sha256Hex(rawKey)

  const id = ulid()

  const keyInsert = db.insert(apiKeys).values({
    id,
    siteId,
    userId,
    name: body.name,
    keyHash,
    scopes: body.scopes,
    expiresAt: body.expiresAt,
  })

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'create',
    resource: 'api_key',
    resourceId: id,
    after: { name: body.name, scopes: body.scopes },
  })

  await batchWithAudit(db, [keyInsert], auditInsert)
  alertInBackground(event, userId, 'security.api_key_created', 'A new API key was created',
    `An API key named "${body.name}" (${body.scopes.join(', ')}) was created for your account. It can act on this site as you until it's deleted.`)

  // Raw key shown only once — client must copy it
  return created(event, { id, key: rawKey })
})
