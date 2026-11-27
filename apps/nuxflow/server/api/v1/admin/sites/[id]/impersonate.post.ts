import { defineEventHandler, getRouterParam } from 'h3'
import { and, asc, desc, eq } from 'drizzle-orm'
import { hostingSubscriptions, sessions, users, userSiteRoles } from '@nuxflow/db/schema'
import { useDb } from '../../../../../utils/db'
import { requireSuperAdmin } from '../../../../../utils/permissions'
import { findSite } from '../../../../../utils/pool-sites'
import { issueSiteAuthCode, siteOriginForDomain } from '../../../../../utils/site-auth'
import { writeAuditLog } from '../../../../../utils/audit'
import { forbidden, notFound } from '../../../../../utils/response'

/**
 * Mints a single-use, 60-second sign-in link for a super admin to open a customer site's
 * admin as its owner/admin user (for support & troubleshooting). Strictly audited, refuses
 * to impersonate another super_admin, and works for both control-plane and member-pool sites.
 */
export default defineEventHandler(async (event) => {
  const { userId: actorUserId } = await requireSuperAdmin(event)
  const db = useDb(event)
  const siteId = getRouterParam(event, 'id')!

  const site = await findSite(event, siteId)
  if (!site) throw notFound('Site not found')

  // 1. Prefer the hosting subscription's owner (works for both control-plane and pool sites).
  let targetUserId: string | null
  const sub = await db.query.hostingSubscriptions.findFirst({
    where: eq(hostingSubscriptions.hostedSiteId, siteId),
    columns: { ownerUserId: true },
  })
  if (sub?.ownerUserId) {
    targetUserId = sub.ownerUserId
  }
  else {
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
  const operatorSession = await db.query.sessions.findFirst({
    where: eq(sessions.userId, actorUserId),
    orderBy: [desc(sessions.createdAt)],
    columns: { id: true },
  })
  const parentSessionId = operatorSession?.id ?? `impersonate:${actorUserId}`

  const redirectUri = `impersonate:${site.domain}`
  const code = await issueSiteAuthCode(event, {
    userId: targetUser.id,
    siteId,
    parentSessionId,
    redirectUri,
  })

  await writeAuditLog(event, actorUserId, {
    action: 'impersonate',
    resource: 'site',
    resourceId: siteId,
    after: {
      domain: site.domain,
      targetUserId: targetUser.id,
      targetEmail: targetUser.email,
      poolId: site.poolId ?? null,
    },
  })

  return {
    url: `${siteOriginForDomain(site.domain)}/_nuxflow/auth/impersonate?${new URLSearchParams({ code })}`,
    targetUser: {
      id: targetUser.id,
      name: targetUser.name,
      email: targetUser.email,
    },
  }
})
