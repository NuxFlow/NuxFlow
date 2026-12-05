import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { accounts, siteInvitations, userSiteRoles, users } from '@nuxflow/db/schema'
import { roleAtLeast, type AssignableRole, type Role } from '@nuxflow/db/roles'
import type { Db } from './db'
import { INVITATION_TTL_DAYS } from '../../shared/lib/team-types'
import { checkPlanLimit, limitForRole } from './hosting-plans'

// How long a pending invitation (see site_invitations in packages/db/src/schema/users.ts)
// waits to be accepted. The emailed link lasts as long (invite-email.ts).
export { INVITATION_TTL_DAYS }

/**
 * Records a role for someone invited to a site without granting it: the role is only
 * written once they accept — see activatePendingInvitations(). Nothing about the account
 * itself changes here. (An earlier version "reclaimed" an unclaimed account on the spot —
 * revoking every session, deleting passkeys, scrambling the password — which let any
 * tenant admin lock out a member of any other site just by inviting their address.)
 *
 * Re-inviting refreshes the role, expiry and issue time rather than failing. Returns the
 * unexecuted statement so it can share a batch with its audit row.
 */
export function pendingInvitationInsert(
  db: Db,
  inv: { siteId: string; userId: string; role: AssignableRole; invitedBy: string | null },
) {
  // Deliberately NOT async: Drizzle query builders are thenables, and returning one from an
  // async function would execute it — callers fold this into a db.batch() instead.
  const now = new Date()
  const expiresAt = new Date(now.getTime() + INVITATION_TTL_DAYS * 86_400_000).toISOString()
  return db.insert(siteInvitations)
    .values({ id: ulid(), ...inv, expiresAt })
    .onConflictDoUpdate({
      target: [siteInvitations.siteId, siteInvitations.userId],
      // created_at is when the invitation was (last) issued: the pool sign-in check below
      // compares the password's age with it, so a re-invite must move it too.
      set: { role: inv.role, invitedBy: inv.invitedBy, expiresAt, createdAt: now.toISOString() },
    })
}

/**
 * Drops a person's pending invitation to a site. Every path that writes a role directly
 * (invite of a claimed account, role change, super admin grant) folds this into its batch:
 * a leftover invitation showed the person twice on the Users page, and accepting it later
 * overwrote whatever role they had been given since.
 */
export function clearPendingInvitation(db: Db, userId: string, siteId: string) {
  return db.delete(siteInvitations)
    .where(and(eq(siteInvitations.userId, userId), eq(siteInvitations.siteId, siteId)))
}

export interface AcceptedInvitation {
  siteId: string
  role: AssignableRole
  invitedBy: string | null
  /** False when they already held this role or a higher one — the invitation was just tidied away. */
  changed: boolean
}

export interface InvitationActivation {
  accepted: AcceptedInvitation[]
  /** Kept, not accepted: the site's plan has no room for them. The site's admins are told. */
  heldForPlan: { siteId: string; role: AssignableRole }[]
}

/**
 * Would accepting an invitation for `invited` give someone who holds `existing` more than
 * they have? `member` (a site visitor) ranks above `viewer` only historically, so it is
 * handled apart: a team role is never swapped for `member`, and `member` → any team role
 * is always a step up.
 */
export function isRoleUpgrade(existing: Role | null | undefined, invited: AssignableRole): boolean {
  if (!existing) return true
  if (existing === 'super_admin' || invited === 'member') return false
  if (existing === 'member') return true
  return roleAtLeast(invited, existing) && invited !== existing
}

function parseTime(value: string | null | undefined): number {
  if (!value) return Number.NaN
  // D1's datetime('now') form ("2026-12-05 10:00:00") has no zone; it is UTC.
  return new Date(/z|[+-]\d\d:?\d\d$/i.test(value) ? value : `${value.replace(' ', 'T')}Z`).getTime()
}

/**
 * Turns a user's unexpired pending invitations into real site roles. Called when they
 * prove they control the mailbox: completing the emailed set-password link (which also
 * replaces whatever password a pre-registering party may have set — onPasswordReset), or
 * signing in with a verified address (session hook on the control plane, pool sign-in).
 *
 * `credentialUpdatedAt` (the sign-in paths): the password must have been set at or after
 * the invitation was issued, so someone who pre-registered the address can't collect an
 * invitation just because the real owner later clicked a verification link. `null` = no
 * password at all (Google/GitHub, passkey), which can't have been planted that way.
 *
 * Never lowers a role — accepting an old Viewer invitation must not demote someone made
 * Admin since — and never touches a super admin. An invitation the site's plan has no room
 * for is kept (so it can still be accepted once there is room) and reported.
 */
export async function activatePendingInvitations(db: Db, userId: string, credentialUpdatedAt?: string | null): Promise<InvitationActivation> {
  const now = new Date().toISOString()
  const pending = await db.query.siteInvitations.findMany({
    where: (i, { and, eq, gt }) => and(eq(i.userId, userId), gt(i.expiresAt, now)),
  })
  const result: InvitationActivation = { accepted: [], heldForPlan: [] }
  for (const inv of pending) {
    if (credentialUpdatedAt && parseTime(credentialUpdatedAt) < parseTime(inv.createdAt)) continue
    const existing = await db.query.userSiteRoles.findFirst({
      where: (r, { and, eq }) => and(eq(r.userId, userId), eq(r.siteId, inv.siteId)),
      columns: { id: true, role: true },
    })
    if (existing && !isRoleUpgrade(existing.role, inv.role)) {
      await db.delete(siteInvitations).where(eq(siteInvitations.id, inv.id))
      result.accepted.push({ siteId: inv.siteId, role: inv.role, invitedBy: inv.invitedBy, changed: false })
      continue
    }
    // The invitation already holds its place in the plan's count (planUsage counts open
    // invitations), so this only fails when the site went over since it was sent.
    const check = await checkPlanLimit(db, inv.siteId, limitForRole(inv.role), 0)
    if (!check.allowed) {
      result.heldForPlan.push({ siteId: inv.siteId, role: inv.role })
      continue
    }
    await db.batch([
      db.insert(userSiteRoles)
        .values({ id: ulid(), userId, siteId: inv.siteId, role: inv.role })
        .onConflictDoUpdate({ target: [userSiteRoles.userId, userSiteRoles.siteId], set: { role: inv.role } }),
      db.delete(siteInvitations).where(eq(siteInvitations.id, inv.id)),
    ])
    result.accepted.push({ siteId: inv.siteId, role: inv.role, invitedBy: inv.invitedBy, changed: true })
  }
  return result
}

/**
 * activatePendingInvitations() at sign-in on the control plane: only for a verified
 * address, and with the password's age checked against each invitation (see above). A
 * cheap no-op for the usual case of nobody waiting on an invitation.
 */
export async function acceptInvitationsAtSignIn(db: Db, userId: string): Promise<InvitationActivation> {
  const none: InvitationActivation = { accepted: [], heldForPlan: [] }
  const waiting = await db.query.siteInvitations.findFirst({ where: eq(siteInvitations.userId, userId), columns: { id: true } })
  if (!waiting) return none
  const user = await db.query.users.findFirst({ where: eq(users.id, userId), columns: { emailVerified: true } })
  if (!user?.emailVerified) return none
  const credential = await db.query.accounts.findFirst({
    where: and(eq(accounts.userId, userId), eq(accounts.providerId, 'credential')),
    columns: { updatedAt: true },
  })
  return activatePendingInvitations(db, userId, credential?.updatedAt ?? null)
}
