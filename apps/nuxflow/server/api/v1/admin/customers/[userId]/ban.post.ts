import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { and, eq, ne } from 'drizzle-orm'
import { hostingSubscriptions, sessions, siteSessions, users } from '@nuxflow/db/schema'
import { useDb } from '../../../../../utils/db'
import { requireSuperAdmin } from '../../../../../utils/permissions'
import { requireControlPlane } from '../../../../../utils/control-plane'
import { parseBody } from '../../../../../utils/validate'
import { writeAuditLog } from '../../../../../utils/audit'
import { findSite } from '../../../../../utils/pool-sites'
import { updateSiteRecord } from '../../../../../utils/site-admin'
import { callPool, poolAdminStub } from '../../../../../utils/pools'
import { POOL_PROTOCOL } from '../../../../../utils/pool-admin'
import { eventForSite, getPrimarySite } from '../../../../../utils/site-info'
import { badRequest, notFound } from '../../../../../utils/response'

const bodySchema = z.object({
  banned: z.boolean(),
  reason: z.string().trim().max(500).optional(),
  suspendSites: z.boolean().optional().default(true),
})

/** Bans or unbans a customer account, revoking active sessions and optionally suspending their hosted sites. */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  const { userId: actorId } = await requireSuperAdmin(event)
  const targetUserId = getRouterParam(event, 'userId')
  if (!targetUserId) throw badRequest('Missing userId')
  if (targetUserId === actorId) throw badRequest('You cannot ban your own account.')

  const body = await parseBody(event, bodySchema)
  const db = useDb(event)

  const target = await db.query.users.findFirst({
    where: eq(users.id, targetUserId),
    columns: { id: true, email: true, banned: true },
  })
  if (!target) throw notFound('User not found')

  const now = new Date().toISOString()
  await db.update(users).set({
    banned: body.banned,
    banReason: body.banned ? (body.reason || null) : null,
    bannedAt: body.banned ? now : null,
    updatedAt: now,
  }).where(eq(users.id, targetUserId))

  if (body.banned) {
    await Promise.all([
      db.delete(sessions).where(eq(sessions.userId, targetUserId)),
      db.delete(siteSessions).where(eq(siteSessions.userId, targetUserId)),
    ])
  }

  let suspendedSites = 0
  if (body.banned && body.suspendSites) {
    const subs = await db.select({ hostedSiteId: hostingSubscriptions.hostedSiteId })
      .from(hostingSubscriptions)
      .where(and(eq(hostingSubscriptions.ownerUserId, targetUserId), ne(hostingSubscriptions.status, 'deleted')))
    const primary = await getPrimarySite(event)
    const primaryEvent = primary ? eventForSite(event, primary.id) : event

    for (const sub of subs) {
      if (!sub.hostedSiteId) continue
      const site = await findSite(primaryEvent, sub.hostedSiteId).catch(() => null)
      if (!site || site.status === 'suspended') continue
      const changes = { status: 'suspended' as const, suspendedReason: body.reason || 'Account suspended' }
      if (!site.poolId) {
        await updateSiteRecord(primaryEvent, site.id, changes, actorId, { quiet: true })
      } else {
        const stub = poolAdminStub(primaryEvent, site.poolId)
        if (stub) {
          await callPool(stub.updateSite({ protocol: POOL_PROTOCOL, siteId: site.id, changes, actorUserId: actorId, quiet: true }), `pool ${site.poolId}`)
        }
      }
      suspendedSites++
    }
  }

  await writeAuditLog(event, actorId, {
    action: 'update',
    resource: 'user',
    resourceId: targetUserId,
    before: { banned: target.banned },
    after: { banned: body.banned, reason: body.reason ?? null, suspendedSites },
  })

  return { ok: true, banned: body.banned, suspendedSites }
})
