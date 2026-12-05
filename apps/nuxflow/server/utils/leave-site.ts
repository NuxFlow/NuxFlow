// "Leave this site" (My account) and handing the site over when you're its last admin.
// Reached through DELETE /api/v1/users/<your own id>?leave=1[&handOverTo=<id>] — the same
// route admins use to remove people, so no new typed route file (TS2589).
import type { H3Event } from 'h3'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { apiKeys, subscriptions, userSiteRoles, users } from '@nuxflow/db/schema'
import { isTeamRole, ROLE_LABELS, type Role } from '@nuxflow/db/roles'
import { useDb } from './db'
import { buildAuditLogInsert, batchWithAudit } from './audit'
import { clearCachedRole } from './role-cache'
import { clearPendingInvitation } from './invitations'
import { lastAdminGuard } from './site-admins'
import { isUnclaimedAccount } from './user-provisioning'
import { alertRoleChanged } from './security-alerts'
import { notifySiteRole } from './notify'
import { waitUntil } from './cf-env'
import { badRequest, conflict, forbidden, httpError, notFound } from './response'

export interface LeaveSiteResult {
  left: true
  /** Who was made admin, when the last admin handed the site over. */
  handedOverTo?: string
}

/**
 * Takes the caller's role on the site away. Refused for a super admin (another super admin
 * revokes it), for anyone still paying for a membership here (cancel it first, or billing
 * would carry on for a site they've left), and for the last admin unless `handOverTo`
 * names someone on the team who has accepted their place — they're made admin first.
 */
export async function leaveSite(
  event: H3Event,
  siteId: string,
  userId: string,
  opts: { handOverTo?: string },
): Promise<LeaveSiteResult> {
  const db = useDb(event)
  const mine = await db.query.userSiteRoles.findFirst({
    where: and(eq(userSiteRoles.userId, userId), eq(userSiteRoles.siteId, siteId)),
    columns: { role: true },
  })
  if (!mine) notFound("You don't have a role on this site")
  const role = mine.role as Role
  if (role === 'super_admin') {
    conflict('A super admin can\'t leave a site. Ask another super admin to remove super admin from you first.')
  }

  // A membership still being paid for. A free one just ends with the role; one already set
  // to end at the period's close is fine too — access runs out by itself.
  const paying = await db.query.subscriptions.findFirst({
    where: and(
      eq(subscriptions.userId, userId),
      eq(subscriptions.siteId, siteId),
      inArray(subscriptions.status, ['active', 'trialing', 'past_due']),
      eq(subscriptions.cancelAtPeriodEnd, false),
      sql`substr(${subscriptions.providerSubscriptionId}, 1, 5) <> 'free_'`,
    ),
    columns: { id: true },
  })
  if (paying) {
    httpError({ status: 409, message: 'Cancel your membership before leaving this site, so you stop being charged.', data: { code: 'active_membership' } })
  }

  let handedOverTo: string | undefined
  if (role === 'admin') {
    const [row] = await db.select({ n: sql<number>`count(*)` }).from(userSiteRoles)
      .where(and(eq(userSiteRoles.siteId, siteId), inArray(userSiteRoles.role, ['admin', 'super_admin'])))
    const lastAdmin = (row?.n ?? 0) <= 1
    if (lastAdmin && !opts.handOverTo) {
      httpError({ status: 409, message: 'You\'re the only admin. Choose someone to hand the site over to first.', data: { code: 'last_admin' } })
    }
    if (opts.handOverTo) {
      handedOverTo = await handOver(event, siteId, userId, opts.handOverTo)
    }
  }
  else if (opts.handOverTo) {
    forbidden('Only an admin can hand the site over')
  }

  const [removed] = await db
    .delete(userSiteRoles)
    .where(and(eq(userSiteRoles.userId, userId), eq(userSiteRoles.siteId, siteId), role === 'admin' ? lastAdminGuard(siteId) : undefined))
    .returning({ id: userSiteRoles.id })
  if (!removed) conflict('This site must keep at least one admin')

  await batchWithAudit(db, [
    db.delete(apiKeys).where(and(eq(apiKeys.userId, userId), eq(apiKeys.siteId, siteId))),
    clearPendingInvitation(db, userId, siteId),
    // A free membership ends with the role (paid ones were refused above).
    db.update(subscriptions)
      .set({ status: 'cancelled', cancelledAt: new Date().toISOString() })
      .where(and(
        eq(subscriptions.userId, userId),
        eq(subscriptions.siteId, siteId),
        inArray(subscriptions.status, ['active', 'trialing']),
        sql`substr(${subscriptions.providerSubscriptionId}, 1, 5) = 'free_'`,
      )),
  ], buildAuditLogInsert(event, userId, {
    action: 'leave',
    resource: 'user',
    resourceId: userId,
    before: { role },
    after: handedOverTo ? { handedOverTo } : undefined,
  }))
  clearCachedRole(userId, siteId)

  if (isTeamRole(role)) {
    waitUntil(event, (async () => {
      const me = await db.query.users.findFirst({ where: eq(users.id, userId), columns: { name: true, email: true } })
      const who = me?.name || me?.email || 'Someone'
      await notifySiteRole(event, {
        siteId,
        minRole: 'admin',
        excludeUserId: userId,
        type: 'team.left',
        title: `${who} left the site`,
        body: `${who} (${ROLE_LABELS[role]}) removed themselves from this site.`,
        pushUrl: '/admin/users',
        actionLabel: 'See your team',
      })
    })().catch(err => console.error('[leave-site] Notifying admins failed:', err)))
  }

  return { left: true, handedOverTo }
}

/** Makes `targetId` an admin, for the last admin leaving. Returns their id. */
async function handOver(event: H3Event, siteId: string, userId: string, targetId: string): Promise<string> {
  if (targetId === userId) badRequest('Choose someone else to hand the site over to')
  const db = useDb(event)
  const target = await db.query.userSiteRoles.findFirst({
    where: and(eq(userSiteRoles.userId, targetId), eq(userSiteRoles.siteId, siteId)),
    columns: { role: true },
  })
  if (!target || !isTeamRole(target.role as Role)) {
    badRequest('The site can only be handed to someone on its team')
  }
  const account = await db.query.users.findFirst({ where: eq(users.id, targetId), columns: { emailVerified: true } })
  // Someone who hasn't accepted their place may not control the account (see
  // isUnclaimedAccount): the site would go to whoever pre-registered the address.
  if (!account || await isUnclaimedAccount(db, targetId, account.emailVerified)) {
    badRequest('That person hasn\'t accepted their invitation yet, so the site can\'t be handed to them')
  }
  const before = target.role as Role
  await batchWithAudit(db, [
    db.update(userSiteRoles).set({ role: 'admin' }).where(and(eq(userSiteRoles.userId, targetId), eq(userSiteRoles.siteId, siteId))),
    clearPendingInvitation(db, targetId, siteId),
  ], buildAuditLogInsert(event, userId, {
    action: 'update',
    resource: 'user',
    resourceId: targetId,
    before: { role: before },
    after: { role: 'admin' },
  }))
  clearCachedRole(targetId, siteId)
  alertRoleChanged(event, targetId, before, 'admin')
  return targetId
}
