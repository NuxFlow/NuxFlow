import { getHeader } from 'h3'
import type { H3Event } from 'h3'
import { ulid } from 'ulid'
import { and, eq } from 'drizzle-orm'
import { auditLogs, userSiteRoles, users } from '@nuxflow/db/schema'
import { ROLE_LABELS, roleAtLeast, type AssignableRole } from '@nuxflow/db/roles'
import { useDb } from './db'
import { getClientIp } from './client-ip'
import { notifySiteRole, sendNotification } from './notify'
import { clearCachedRole } from './role-cache'
import { waitUntil } from './cf-env'
import type { InvitationActivation } from './invitations'

async function personLabel(event: H3Event, userId: string): Promise<string> {
  const user = await useDb(event).query.users.findFirst({ where: eq(users.id, userId), columns: { name: true, email: true } })
  if (!user) return 'Someone'
  return user.name && user.email ? `${user.name} (${user.email})` : (user.name || user.email || 'Someone')
}

/**
 * Tells a site about an invitation's outcome: to whoever sent it when they're still one of
 * its admins, otherwise to every admin (`team.invitation`).
 */
export async function notifyInvitationOutcome(
  event: H3Event,
  opts: { siteId: string; invitedBy: string | null; title: string; body: string },
): Promise<void> {
  const db = useDb(event)
  const inviter = opts.invitedBy
    ? await db.query.userSiteRoles.findFirst({
        where: and(eq(userSiteRoles.userId, opts.invitedBy), eq(userSiteRoles.siteId, opts.siteId)),
        columns: { role: true },
      })
    : null
  const common = { siteId: opts.siteId, type: 'team.invitation', title: opts.title, body: opts.body, pushUrl: '/admin/users', actionLabel: 'See your team' }
  if (opts.invitedBy && inviter && roleAtLeast(inviter.role, 'admin')) {
    await sendNotification({ ...common, userId: opts.invitedBy }, event)
    return
  }
  await notifySiteRole(event, { ...common, minRole: 'admin' })
}

/**
 * After activatePendingInvitations(): clears the role cache for each site that changed,
 * writes an audit row on each site (inserted for that site directly — on the accounts
 * origin the request has no site of its own), tells the inviter, and tells admins about an
 * invitation the plan had no room for. The notices run in the background; never throws.
 */
export function announceInvitationResults(event: H3Event, userId: string, result: InvitationActivation): void {
  for (const a of result.accepted) clearCachedRole(userId, a.siteId)
  if (result.accepted.length === 0 && result.heldForPlan.length === 0) return
  waitUntil(event, (async () => {
    const db = useDb(event)
    const who = await personLabel(event, userId)
    for (const a of result.accepted) {
      await db.insert(auditLogs).values({
        id: ulid(),
        siteId: a.siteId,
        userId,
        action: 'accept',
        resource: 'user_invitation',
        resourceId: userId,
        after: { role: a.role, ...(a.changed ? {} : { alreadyHadRole: true }) },
        ipAddress: getClientIp(event) ?? null,
        userAgent: getHeader(event, 'user-agent') ?? null,
      })
      await notifyInvitationOutcome(event, {
        siteId: a.siteId,
        invitedBy: a.invitedBy,
        title: `${who} accepted your invitation`,
        body: `${who} accepted the invitation and is now ${articleFor(a.role)} ${ROLE_LABELS[a.role]} on this site.`,
      })
    }
    for (const h of result.heldForPlan) {
      await notifySiteRole(event, {
        siteId: h.siteId,
        minRole: 'admin',
        type: 'system.plan_limit',
        title: `${who} couldn't join: the plan is full`,
        body: `${who} accepted an invitation to be ${articleFor(h.role)} ${ROLE_LABELS[h.role]}, but this site's hosting plan has no room for them. Free up a place or move to a bigger plan, and the invitation will work the next time they sign in.`,
        data: { limit: h.role === 'member' ? 'members' : 'team' },
        pushUrl: '/admin/users',
      })
    }
  })().catch(err => console.error('[invitations] Announcing accepted invitations failed:', err)))
}

export function articleFor(role: AssignableRole): string {
  return role === 'admin' || role === 'editor' || role === 'author' ? 'an' : 'a'
}
