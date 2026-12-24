import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { requireSiteId } from '../../../utils/site-context'
import { requireRole, roleAtLeast } from '../../../utils/permissions'
import { isForeignOriginRequest } from '../../../utils/csrf'
import { writeAuditLog } from '../../../utils/audit'
import { disconnectOAuthConnection } from '../../../utils/oauth/tokens'

// Disconnecting an app ends its tokens at once. Not under /api (TS2589), so the CSRF check
// is here.
const bodySchema = z.object({ action: z.literal('disconnect'), id: z.string().min(1).max(64) })

export default defineEventHandler(async (event): Promise<{ ok: true }> => {
  if (isForeignOriginRequest(event)) forbidden('This can only be used on this site')
  const siteId = requireSiteId(event)
  const { userId, role } = await requireRole(event, 'author')
  const body = await parseBody(event, bodySchema)
  const removed = await disconnectOAuthConnection(useDb(event), siteId, body.id, { userId, all: roleAtLeast(role, 'admin') })
  if (!removed) notFound('That app isn\'t connected')
  await writeAuditLog(event, userId, { action: 'delete', resource: 'oauth_connection', resourceId: removed.id, before: { app: removed.clientName, userId: removed.userId } })
  return { ok: true }
})
