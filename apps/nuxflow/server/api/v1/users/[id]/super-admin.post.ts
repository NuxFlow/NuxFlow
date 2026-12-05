import { defineEventHandler, getRouterParam } from 'h3'
import { requireSiteId } from '../../../../utils/site-context'
import { useDb } from '../../../../utils/db'
import { users, userSiteRoles } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { requireSuperAdmin, getUserSiteRole } from '../../../../utils/permissions'
import { requireControlPlane } from '../../../../utils/control-plane'
import { buildAuditLogInsert, batchWithAudit } from '../../../../utils/audit'
import { clearCachedRole } from '../../../../utils/role-cache'
import { alertRoleChanged } from '../../../../utils/security-alerts'
import { clearPendingInvitation } from '../../../../utils/invitations'
import { isUnclaimedAccount } from '../../../../utils/user-provisioning'

// Grants super_admin on the CURRENT site for the target user. hasSuperAdminRole()
// treats "a super_admin row on ANY site" as platform-wide super admin status, so this
// is the whole mechanism — there's no separate global flag to set. Deliberately its own
// endpoint rather than a branch of PATCH /api/v1/users/:id: that route is usable by any
// site 'admin' and explicitly blocks the super_admin role value, since granting it is
// meaningfully more sensitive than a normal role change. The setup wizard is the only
// other way to create one, and it also reseeds the site's content.
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  const { userId } = await requireSuperAdmin(event)
  const siteId = requireSiteId(event)
  const targetId = getRouterParam(event, 'id')!

  const db = useDb(event)

  const target = await db.query.users.findFirst({ where: eq(users.id, targetId), columns: { id: true, emailVerified: true } })
  if (!target) throw notFound('User not found')

  const existing = await getUserSiteRole(db, targetId, siteId)

  if (existing?.role === 'super_admin') {
    return { success: true, alreadySuperAdmin: true }
  }

  // Only someone already on this site's team, on an account its owner has claimed. Granting
  // it to an invitation nobody has accepted (or a self-registered, unverified account)
  // would hand platform-wide control to whoever pre-registered that address — the very
  // thing pending invitations exist to prevent (invitations.ts).
  if (!existing) throw conflict('Add them to this site and wait for them to accept before making them a super admin.')
  if (await isUnclaimedAccount(db, targetId, Boolean(target.emailVerified))) {
    throw conflict("This person hasn't confirmed their email address yet. Wait until they have accepted their invitation.")
  }

  const write = db.update(userSiteRoles).set({ role: 'super_admin' })
    .where(and(eq(userSiteRoles.userId, targetId), eq(userSiteRoles.siteId, siteId)))

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'grant_super_admin',
    resource: 'user',
    resourceId: targetId,
    before: existing ? { role: existing.role } : undefined,
    after: { role: 'super_admin' },
  })
  await batchWithAudit(db, [write, clearPendingInvitation(db, targetId, siteId)], auditInsert)
  clearCachedRole(targetId, siteId)
  alertRoleChanged(event, targetId, existing?.role, 'super_admin')

  return { success: true, alreadySuperAdmin: false }
})
