// ── Users & roles restore ─────────────────────────────────────────────────────
import { clearPendingInvitation, pendingInvitationInsert } from '../invitations'
import { invitationEmailDetails } from '../invite-email'
// Matched by email (the natural key — accounts are global, not per-site; see
// user-provisioning.ts). Restoring onto a brand-new deployment means none of the
// original site's users exist there yet, so this provisions a fresh account (same
// temp-password + "set your password" email pattern as a normal invite) for anyone
// not already found by email, then assigns them the backed-up role. Never restores
// 'super_admin' — buildBackup() already excludes it (see BackupUserRole), so this can
// only ever grant real roles, same restriction PATCH/POST /api/v1/users enforce.
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { userSiteRoles } from '@nuxflow/db/schema'
import { ulid } from 'ulid'
import type { Db } from '../db'
import { checkPlanLimit, limitForRole } from '../hosting-plans'
import { noteLimit } from './plan-limits'
import { findOrCreateUserAccount, sendSetPasswordEmail } from '../user-provisioning'
import { clearCachedRole } from '../role-cache'
import { RESTORABLE_ROLES } from './types'
import type { NuxFlowBackup, RestoreOptions, RestoreResult } from './types'

export async function restoreUsers(
  event: H3Event,
  db: Db,
  siteId: string,
  backup: NuxFlowBackup,
  opts: RestoreOptions,
  result: RestoreResult,
): Promise<void> {
  if (!opts.what.includes('users') || !backup.users) return

  // One prefetch of this site's existing roles (joined to email) instead of one
  // getUserSiteRole() findFirst() per backup user. findOrCreateUserAccount() below still
  // does its own per-user account lookup/creation — that's global account provisioning
  // shared with the invite flow (accounts have no siteId), not the per-site matching key
  // this prefetch targets, so it isn't something a single inArray() could replace.
  const existingRoleRows = await db.query.userSiteRoles.findMany({
    where: eq(userSiteRoles.siteId, siteId),
    with: { user: { columns: { email: true } } },
  })
  const roleByEmail = new Map<string, { userId: string; role: string }>()
  for (const r of existingRoleRows) {
    if (r.user) roleByEmail.set(r.user.email.toLowerCase(), { userId: r.userId, role: r.role })
  }
  let adminCount = existingRoleRows.filter(r => r.role === 'admin' || r.role === 'super_admin').length

  for (const backupUser of backup.users) {
    // Second, redundant check on top of parseBackupJson()'s schema: applyBackup() is
    // also called from demo-import.post.ts and directly from tests with a plain object
    // literal, neither of which necessarily went through that schema — this is the one
    // check guaranteed to run no matter how the caller obtained `backup`.
    if (!(RESTORABLE_ROLES as readonly string[]).includes(backupUser.role)) {
      result.users.skipped++
      continue
    }

    const email = backupUser.email.toLowerCase()
    const existingEntry = roleByEmail.get(email)
    // Someone not on the site yet, or upgrading between member and team, takes a place
    // in the plan's team or member limit — checked before an account is created or email sent.
    const needsLimitCheck = !existingEntry
      || (opts.conflictMode === 'overwrite' && existingEntry.role !== 'super_admin' && limitForRole(existingEntry.role) !== limitForRole(backupUser.role))
    if (needsLimitCheck && !(await checkPlanLimit(db, siteId, limitForRole(backupUser.role))).allowed) {
      noteLimit(result, limitForRole(backupUser.role))
      result.users.skipped++
      continue
    }
    const { userId: targetUserId, status } = await findOrCreateUserAccount(event, {
      name: backupUser.name,
      email,
    })

    // An unclaimed account (see isUnclaimedAccount) is never granted a role directly —
    // it gets a pending invitation that only turns into a role once whoever controls the
    // mailbox uses the set-password link. The account itself is left untouched: a
    // hand-edited backup naming someone's address must not lock them out of the account
    // they already use on other sites.
    if (status === 'unclaimed') {
      const existingRole = roleByEmail.get(email)
      if (existingRole && opts.conflictMode !== 'overwrite') {
        result.users.skipped++
        continue
      }
      await pendingInvitationInsert(db, { siteId, userId: targetUserId, role: backupUser.role, invitedBy: null })
      result.users.created++
      await sendSetPasswordEmail(event, email, siteId, 'invite', await invitationEmailDetails(event, db, { siteId, userId: targetUserId, inviterId: opts.authorId ?? null }))
      continue
    }

    const existingRole = roleByEmail.get(email)
    if (existingRole) {
      const isSelfDemotion = Boolean(opts.authorId && targetUserId === opts.authorId && existingRole.role !== backupUser.role)
      const wouldDropLastAdmin = existingRole.role === 'admin' && backupUser.role !== 'admin' && adminCount <= 1
      if (opts.conflictMode === 'overwrite' && existingRole.role !== 'super_admin' && !isSelfDemotion && !wouldDropLastAdmin) {
        await db.batch([
          db.update(userSiteRoles).set({ role: backupUser.role })
            .where(and(eq(userSiteRoles.userId, targetUserId), eq(userSiteRoles.siteId, siteId))),
          clearPendingInvitation(db, targetUserId, siteId),
        ])
        clearCachedRole(targetUserId, siteId)
        if (existingRole.role === 'admin' && backupUser.role !== 'admin') adminCount--
        else if (existingRole.role !== 'admin' && backupUser.role === 'admin') adminCount++
        result.users.updated++
        roleByEmail.set(email, { userId: targetUserId, role: backupUser.role })
      } else {
        result.users.skipped++
      }
    } else {
      await db.batch([
        db.insert(userSiteRoles).values({ id: ulid(), userId: targetUserId, siteId, role: backupUser.role }),
        // Accepting a leftover invitation later would otherwise overwrite this role.
        clearPendingInvitation(db, targetUserId, siteId),
      ])
      clearCachedRole(targetUserId, siteId)
      if (backupUser.role === 'admin') adminCount++
      result.users.created++
      // Handles a duplicate email within the same backup.json (hand-edited — a real
      // export can't produce one): the second entry now sees the role the first entry
      // just created instead of trying to insert a second row for the same
      // (userId, siteId) pair.
      roleByEmail.set(email, { userId: targetUserId, role: backupUser.role })
    }

    if (status === 'new') await sendSetPasswordEmail(event, email, siteId)
  }
}
