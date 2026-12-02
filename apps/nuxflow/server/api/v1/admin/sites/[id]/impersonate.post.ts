import { defineEventHandler, getHeader, getRouterParam } from 'h3'
import { and, asc, desc, eq, gt } from 'drizzle-orm'
import { auditLogs, hostingSubscriptions, sessions, users, userSiteRoles } from '@nuxflow/db/schema'
import { useDb } from '../../../../../utils/db'
import { requireSuperAdmin } from '../../../../../utils/permissions'
import { requireControlPlane } from '../../../../../utils/control-plane'
import { getAuthSession } from '../../../../../utils/auth'
import { findSite } from '../../../../../utils/pool-sites'
import { issueSiteAuthCode, siteOriginForDomain } from '../../../../../utils/site-auth'
import { writeAuditLog } from '../../../../../utils/audit'
import { forbidden, notFound, unauthorized } from '../../../../../utils/response'
import { getClientIp } from '../../../../../utils/client-ip'
import { ulid } from 'ulid'

/**
 * Mints a single-use, 60-second sign-in link for a super admin to open a customer site's
 * admin as its owner/admin user (for support & troubleshooting). Strictly audited, refuses
 * to impersonate another super_admin, and works for both control-plane and member-pool sites.
 */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  const { userId: actorUserId } = await requireSuperAdmin(event)
  const db = useDb(event)
  const siteId = getRouterParam(event, 'id')!

  const site = await findSite(event, siteId)
  if (!site) throw notFound('Site not found')

  // 1. Prefer the latest hosting subscription's owner (works for both control-plane and pool sites).
  let targetUserId: string | null = null
  const sub = await db.query.hostingSubscriptions.findFirst({
    where: eq(hostingSubscriptions.hostedSiteId, siteId),
    orderBy: [desc(hostingSubscriptions.createdAt)],
    columns: { ownerUserId: true },
  })
  if (sub?.ownerUserId) {
    targetUserId = sub.ownerUserId
  }
  else if (!site.poolId) {
    // 2. Fallback for hand-made sites on the control plane: pick the earliest non-super-admin site admin.
    const adminGrant = await db.query.userSiteRoles.findFirst({
      where: and(eq(userSiteRoles.siteId, siteId), eq(userSiteRoles.role, 'admin')),
      orderBy: [asc(userSiteRoles.createdAt)],
      columns: { userId: true },
    })
    targetUserId = adminGrant?.userId ?? null
  }

  if (!targetUserId) {
    throw notFound('No customer admin account was found for this site.')
  }

  // Never allow impersonating a super_admin account.
  const superGrant = await db.query.userSiteRoles.findFirst({
    where: and(eq(userSiteRoles.userId, targetUserId), eq(userSiteRoles.role, 'super_admin')),
    columns: { userId: true },
  })
  if (superGrant) {
    throw forbidden('Super admin accounts cannot be impersonated.')
  }

  const targetUser = await db.query.users.findFirst({
    where: eq(users.id, targetUserId),
    columns: { id: true, name: true, email: true },
  })
  if (!targetUser) throw notFound('Customer account not found.')

  // Bind the impersonated site session to the operator's real `sessions` row so FK constraints
  // hold and signing out of the operator's session immediately revokes the impersonation too.
  const now = new Date().toISOString()
  const activeSession = await getAuthSession(event).catch(() => null)
  const sessionObj = activeSession?.session as { id?: string; parentSessionId?: string } | undefined
  const candidateId = sessionObj?.parentSessionId ?? sessionObj?.id
  const matchedSession = candidateId
    ? await db.query.sessions.findFirst({
        where: and(eq(sessions.id, candidateId), eq(sessions.userId, actorUserId), gt(sessions.expiresAt, now)),
        columns: { id: true },
      })
    : null
  const operatorSession = matchedSession ?? await db.query.sessions.findFirst({
    where: and(eq(sessions.userId, actorUserId), gt(sessions.expiresAt, now)),
    orderBy: [desc(sessions.createdAt)],
    columns: { id: true },
  })
  if (!operatorSession) {
    throw unauthorized('No active operator session found to bind impersonation')
  }
  const parentSessionId = operatorSession.id

  const redirectUri = `impersonate:${site.domain}`
  const code = await issueSiteAuthCode(event, {
    userId: targetUser.id,
    siteId,
    parentSessionId,
    redirectUri,
    impersonatedBy: actorUserId,
  })

  const auditAfter = {
    domain: site.domain,
    targetUserId: targetUser.id,
    targetEmail: targetUser.email,
    poolId: site.poolId ?? null,
    impersonatedBy: actorUserId,
  }
  await writeAuditLog(event, actorUserId, {
    action: 'impersonate',
    resource: 'site',
    resourceId: siteId,
    after: auditAfter,
  })
  if (!site.poolId && siteId !== event.context.siteId) {
    await db.insert(auditLogs).values({
      id: ulid(),
      siteId,
      userId: actorUserId,
      action: 'impersonate',
      resource: 'site',
      resourceId: siteId,
      after: auditAfter,
      ipAddress: getClientIp(event) ?? null,
      userAgent: getHeader(event, 'user-agent') ?? null,
    })
  }

  return {
    url: `${siteOriginForDomain(site.domain)}/_nuxflow/auth/impersonate?${new URLSearchParams({ code })}`,
    targetUser: {
      id: targetUser.id,
      name: targetUser.name,
      email: targetUser.email,
    },
  }
})
