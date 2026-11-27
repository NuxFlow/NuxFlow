import { defineEventHandler, getHeader, getRouterParam } from 'h3'
import { and, eq, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { auditLogs, sites } from '@nuxflow/db/schema'
import { sha256Hex } from '../../../../../utils/buffer'
import { useDb } from '../../../../../utils/db'
import { requireSuperAdmin } from '../../../../../utils/permissions'
import { requireControlPlane } from '../../../../../utils/control-plane'
import { getClientIp } from '../../../../../utils/client-ip'
import { randomToken } from '../../../../../../shared/lib/base64'

/**
 * Super Admin → Sites: regenerates a one-time /setup token for a site that hasn't finished
 * setup yet, invalidating any previous link. Only control-plane sites use setup links
 * (pool sites are created ready-to-use with an owner).
 */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  const { userId } = await requireSuperAdmin(event)
  const id = getRouterParam(event, 'id')!
  const db = useDb(event)

  const existing = await db.query.sites.findFirst({
    where: eq(sites.id, id),
    columns: { id: true, domain: true, setupCompleted: true },
  })
  if (!existing) throw notFound('Site not found')
  if (existing.setupCompleted) throw conflict('This site has already completed setup.')

  const setupToken = randomToken()
  const setupTokenHash = await sha256Hex(setupToken)

  const [updated] = await db.update(sites)
    .set({ setupTokenHash, updatedAt: sql`(datetime('now'))` })
    .where(and(eq(sites.id, id), eq(sites.setupCompleted, false)))
    .returning({ id: sites.id, domain: sites.domain })
  if (!updated) throw conflict('This site has already completed setup.')

  await db.insert(auditLogs).values({
    id: ulid(),
    siteId: id,
    userId,
    action: 'update',
    resource: 'site',
    resourceId: id,
    after: { setupTokenRegenerated: true },
    ipAddress: getClientIp(event) ?? null,
    userAgent: getHeader(event, 'user-agent') ?? null,
  })

  return { id: updated.id, domain: updated.domain, setupToken }
})
