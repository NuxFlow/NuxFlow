import { defineEventHandler, getRouterParam } from 'h3'
import { requireSiteId } from '../../../utils/site-context'
import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { apiKeys, userSiteRoles, siteInvitations, users } from '@nuxflow/db/schema'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { ASSIGNABLE_ROLES, SELF_SERVE_ROLES, type Role } from '@nuxflow/db/roles'
import { requireRole, getUserSiteRole, assertNotSelfTarget, assertTargetNotSuperAdmin, allowedApiKeyScopesForRole } from '../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { clearCachedRole } from '../../../utils/role-cache'
import { alertRoleChanged } from '../../../utils/security-alerts'
import { assertWithinPlan, limitForRole } from '../../../utils/hosting-plans'
import { isUnclaimedAccount, sendSetPasswordEmail } from '../../../utils/user-provisioning'
import { clearPendingInvitation, pendingInvitationInsert } from '../../../utils/invitations'
import { lastAdminGuard } from '../../../utils/site-admins'
import { invitationEmailDetails } from '../../../utils/invite-email'

const bodySchema = z.object({
  role: z.enum(ASSIGNABLE_ROLES).optional(),
})

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const targetId = getRouterParam(event, 'id')!

  const body = await parseBody(event, bodySchema)
  const db = useDb(event)

  if (body.role) {
    assertNotSelfTarget(targetId, userId, 'You cannot change your own role')

    const existing = await getUserSiteRole(db, targetId, siteId)

    if (!existing) {
      // Not a member — possibly a pending invitation, whose offered role can be changed
      // before it's accepted. Anyone else isn't this site's to modify (and must not get a
      // "your role changed" security alert from a site they don't belong to).
      const invitation = await db.query.siteInvitations.findFirst({
        where: and(eq(siteInvitations.userId, targetId), eq(siteInvitations.siteId, siteId)),
        columns: { role: true },
      })
      if (!invitation) throw notFound('User not found in this site')
      if (limitForRole(invitation.role) !== limitForRole(body.role)) await assertWithinPlan(event, limitForRole(body.role))
      await batchWithAudit(db, [
        db.update(siteInvitations).set({ role: body.role })
          .where(and(eq(siteInvitations.userId, targetId), eq(siteInvitations.siteId, siteId))),
      ], buildAuditLogInsert(event, userId, {
        action: 'update',
        resource: 'user_invitation',
        resourceId: targetId,
        before: { role: invitation.role },
        after: { role: body.role },
      }))
      return { success: true }
    }

    assertTargetNotSuperAdmin(existing.role, 'Cannot modify a super admin\'s role')
    if (existing.role === 'admin' && body.role !== 'admin') {
      const [row] = await db.select({ n: sql<number>`count(*)` }).from(userSiteRoles)
        .where(and(eq(userSiteRoles.siteId, siteId), inArray(userSiteRoles.role, ['admin', 'super_admin'])))
      if ((row?.n ?? 0) <= 1) conflict('This site must keep at least one admin')
    }
    // Moving someone between member and team uses up a place in the other limit.
    if (limitForRole(existing.role) !== limitForRole(body.role)) await assertWithinPlan(event, limitForRole(body.role))

    // Promoting an unclaimed self-serve account (e.g. someone who pre-registered via
    // public registration with an unverified email) must not grant staff access directly;
    // issue a pending invitation so only the mailbox owner can claim the role.
    const isSelfServe = (SELF_SERVE_ROLES as readonly string[]).includes(existing.role)
    const isTargetStaff = !(SELF_SERVE_ROLES as readonly string[]).includes(body.role)
    if (isSelfServe && isTargetStaff) {
      const targetUser = await db.query.users.findFirst({ where: eq(users.id, targetId), columns: { email: true, emailVerified: true } })
      if (targetUser && await isUnclaimedAccount(db, targetId, Boolean(targetUser.emailVerified))) {
        await batchWithAudit(db, [
          pendingInvitationInsert(db, { siteId, userId: targetId, role: body.role, invitedBy: userId }),
        ], buildAuditLogInsert(event, userId, {
          action: 'invite',
          resource: 'user_invitation',
          resourceId: targetId,
          before: { role: existing.role },
          after: { role: body.role, pending: true },
        }))
        await sendSetPasswordEmail(event, targetUser.email.toLowerCase(), siteId, 'invite', await invitationEmailDetails(event, db, { siteId, userId: targetId, inviterId: userId }))
        return { success: true, pendingInvitation: true }
      }
    }

    // The count above gives the friendly message; this condition in the write itself stops
    // two admins demoting each other at the same moment and leaving no admin at all.
    const demotesAdmin = existing.role === 'admin' && body.role !== 'admin'
    const [updated] = await db
      .update(userSiteRoles)
      .set({ role: body.role })
      .where(and(eq(userSiteRoles.userId, targetId), eq(userSiteRoles.siteId, siteId), demotesAdmin ? lastAdminGuard(siteId) : undefined))
      .returning({ id: userSiteRoles.id })
    if (!updated) conflict('This site must keep at least one admin')

    const allowedScopes = new Set(allowedApiKeyScopesForRole(body.role as Role))
    const keyWrites = []
    if (allowedScopes.size === 0) {
      keyWrites.push(db.delete(apiKeys).where(and(eq(apiKeys.userId, targetId), eq(apiKeys.siteId, siteId))))
    } else {
      const existingKeys = await db.query.apiKeys.findMany({
        where: and(eq(apiKeys.userId, targetId), eq(apiKeys.siteId, siteId)),
        columns: { id: true, scopes: true },
      })
      for (const k of existingKeys) {
        const filtered = (k.scopes ?? []).filter(s => allowedScopes.has(s as never))
        if (filtered.length !== (k.scopes ?? []).length) {
          keyWrites.push(
            filtered.length === 0
              ? db.delete(apiKeys).where(and(eq(apiKeys.id, k.id), eq(apiKeys.siteId, siteId)))
              : db.update(apiKeys).set({ scopes: filtered }).where(and(eq(apiKeys.id, k.id), eq(apiKeys.siteId, siteId))),
          )
        }
      }
    }

    const auditInsert = buildAuditLogInsert(event, userId, {
      action: 'update',
      resource: 'user',
      resourceId: targetId,
      before: { role: existing.role },
      after: { role: body.role },
    })
    // The admin's choice here replaces any invitation still waiting for this person.
    await batchWithAudit(db, [clearPendingInvitation(db, targetId, siteId), ...keyWrites], auditInsert)
    clearCachedRole(targetId, siteId)
    if (existing.role !== body.role) alertRoleChanged(event, targetId, existing.role, body.role)
  }

  return { success: true }
})
