import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { requireSiteId } from '../../../utils/site-context'
import { useDb } from '../../../utils/db'
import { apiKeys, userSiteRoles, siteInvitations } from '@nuxflow/db/schema'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { requireRole, requireSiteUser, getUserSiteRole, assertNotSelfTarget, assertTargetNotSuperAdmin } from '../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { clearCachedRole } from '../../../utils/role-cache'
import { clearPendingInvitation } from '../../../utils/invitations'
import { lastAdminGuard } from '../../../utils/site-admins'
import { leaveSite } from '../../../utils/leave-site'

const querySchema = z.object({
  invitation: z.enum(['1']).optional(),
  leave: z.enum(['1']).optional(),
  handOverTo: z.string().min(1).max(64).optional(),
})

export default defineEventHandler(async (event) => {
  const siteId = requireSiteId(event)
  const targetId = getRouterParam(event, 'id')!
  const query = await parseQuery(event, querySchema)

  // ?leave=1 on your own id: leave the site yourself (any role, members included), handing
  // it over first when you're its last admin (leave-site.ts).
  if (query.leave) {
    const { userId: me } = await requireSiteUser(event)
    if (targetId !== me) forbidden('You can only leave a site yourself')
    return await leaveSite(event, siteId, me, { handOverTo: query.handOverTo })
  }

  const { userId } = await requireRole(event, 'admin')
  assertNotSelfTarget(targetId, userId, 'You cannot remove yourself')

  const db = useDb(event)

  // ?invitation=1 withdraws only a pending invitation and leaves any role they already
  // have — a member invited to the team stays a member.
  const onlyInvitation = query.invitation
  const existing = onlyInvitation ? undefined : await getUserSiteRole(db, targetId, siteId)

  if (!existing) {
    // Not a member yet — may still be a pending invitation (see site_invitations), which
    // "Remove" withdraws.
    const invitation = await db.query.siteInvitations.findFirst({
      where: and(eq(siteInvitations.userId, targetId), eq(siteInvitations.siteId, siteId)),
      columns: { role: true },
    })
    if (!invitation) throw notFound('User not found in this site')
    await batchWithAudit(db, [
      db.delete(siteInvitations).where(and(eq(siteInvitations.userId, targetId), eq(siteInvitations.siteId, siteId))),
    ], buildAuditLogInsert(event, userId, {
      action: 'delete',
      resource: 'user_invitation',
      resourceId: targetId,
      before: { role: invitation.role },
    }))
    return noContent(event)
  }

  assertTargetNotSuperAdmin(existing.role, 'Cannot remove a super admin')
  if (existing.role === 'admin') {
    const [row] = await db.select({ n: sql<number>`count(*)` }).from(userSiteRoles)
      .where(and(eq(userSiteRoles.siteId, siteId), inArray(userSiteRoles.role, ['admin', 'super_admin'])))
    if ((row?.n ?? 0) <= 1) conflict('This site must keep at least one admin')
  }

  // Guarded in the write too, so two admins removing each other at once can't both succeed.
  const [removed] = await db
    .delete(userSiteRoles)
    .where(and(eq(userSiteRoles.userId, targetId), eq(userSiteRoles.siteId, siteId), existing.role === 'admin' ? lastAdminGuard(siteId) : undefined))
    .returning({ id: userSiteRoles.id })
  if (!removed) conflict('This site must keep at least one admin')

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'delete',
    resource: 'user',
    resourceId: targetId,
    before: { role: existing.role },
  })
  // Their API keys for this site go too: a key is ignored while its owner has no role here,
  // but would start working again if they were ever added back.
  const keysDelete = db
    .delete(apiKeys)
    .where(and(eq(apiKeys.userId, targetId), eq(apiKeys.siteId, siteId)))
  await batchWithAudit(db, [keysDelete, clearPendingInvitation(db, targetId, siteId)], auditInsert)
  clearCachedRole(targetId, siteId)

  return noContent(event)
})
