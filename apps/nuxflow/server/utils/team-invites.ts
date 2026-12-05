import type { H3Event } from 'h3'
import { ulid } from 'ulid'
import { eq } from 'drizzle-orm'
import { userSiteRoles, users } from '@nuxflow/db/schema'
import { roleWithArticle, type AssignableRole } from '@nuxflow/db/roles'
import { useDb } from './db'
import { buildAuditLogInsert, batchWithAudit } from './audit'
import { sendTemplatedEmail } from './email-template'
import { emailLogTimestamp, lastEmailOutcome, type EmailDeliveryOutcome } from './email'
import { findOrCreateUserAccount, sendSetPasswordEmail } from './user-provisioning'
import { clearCachedRole } from './role-cache'
import { getSiteInfo } from './site-info'
import { clearPendingInvitation, pendingInvitationInsert } from './invitations'
import { invitationEmailDetails } from './invite-email'
import { getUserSiteRole } from './permissions'

export interface InviteOutcome {
  id: string
  name: string
  email: string
  role: AssignableRole
  /** True while they still have to accept (no role yet). */
  pending: boolean
  /** `invitation`: a link to accept (set a password). `added`: they already had an account and were just told. */
  emailKind: 'invitation' | 'added'
  emailDelivery: EmailDeliveryOutcome
}

export class AlreadyOnSiteError extends Error {}

/**
 * Invites one person to the current site. Call after the role and plan checks.
 *
 * - No account yet, or an account nobody has proven they own (isUnclaimedAccount): a
 *   pending invitation, granted when they accept by setting a password from the emailed
 *   link (or signing in with a verified address). New accounts used to get the role at
 *   once, but they can't sign in before setting a password anyway, and holding it as an
 *   invitation means "Invited" means one thing, it expires, and it can be declined.
 * - An account its owner has claimed: the role at once, and a "you've been added" email.
 *
 * Throws AlreadyOnSiteError when they already have a role here.
 */
export async function invitePerson(
  event: H3Event,
  siteId: string,
  inviterId: string,
  input: { name?: string; email: string; role: AssignableRole },
): Promise<InviteOutcome> {
  const db = useDb(event)
  const email = input.email.trim().toLowerCase()
  // A bulk invite may give no name: an existing account keeps its own, a new one gets the
  // address's local part until they change it.
  const existingName = input.name ? null : await db.query.users.findFirst({ where: eq(users.email, email), columns: { name: true } })
  const name = input.name?.trim() || existingName?.name || email.split('@')[0]!

  const { userId, status } = await findOrCreateUserAccount(event, { name, email })
  if (status !== 'new' && await getUserSiteRole(db, userId, siteId)) throw new AlreadyOnSiteError(email)

  const since = emailLogTimestamp()

  if (status === 'new' || status === 'unclaimed') {
    await batchWithAudit(db, [pendingInvitationInsert(db, { siteId, userId, role: input.role, invitedBy: inviterId })], buildAuditLogInsert(event, inviterId, {
      action: 'invite',
      resource: 'user',
      resourceId: userId,
      after: { role: input.role, email, pending: true },
    }))
    const details = await invitationEmailDetails(event, db, { siteId, userId, inviterId, name })
    // In a member pool the control plane sends it and reports back (user-provisioning.ts).
    const emailDelivery = await sendSetPasswordEmail(event, email, siteId, 'invite', details)
      ?? await lastEmailOutcome(event, siteId, email, since)
    return { id: userId, name, email, role: input.role, pending: true, emailKind: 'invitation', emailDelivery }
  }

  // onConflictDoNothing: two concurrent invites for the same person could both pass the
  // check above; the unique index on (user_id, site_id) is the real guard.
  await batchWithAudit(db, [
    db.insert(userSiteRoles).values({ id: ulid(), userId, siteId, role: input.role }).onConflictDoNothing(),
    // A leftover invitation (e.g. from before they verified their address) goes: accepting
    // it later would otherwise overwrite the role given here.
    clearPendingInvitation(db, userId, siteId),
  ], buildAuditLogInsert(event, inviterId, {
    action: 'invite',
    resource: 'user',
    resourceId: userId,
    after: { role: input.role, email },
  }))
  clearCachedRole(userId, siteId)

  const [site, inviter] = await Promise.all([
    getSiteInfo(event, siteId),
    db.query.users.findFirst({ where: eq(users.id, inviterId), columns: { name: true } }),
  ])
  const siteName = site?.name ?? 'NuxFlow'
  const by = inviter?.name ? `${inviter.name} has added you` : 'You\'ve been added'
  await sendTemplatedEmail(event, {
    to: email,
    subject: `You've been added to ${siteName}`,
    category: 'invite',
    template: {
      heading: `You've been added to ${siteName}`,
      paragraphs: [`Hi ${name},`, `${by} to ${siteName} as ${roleWithArticle(input.role)}. Sign in with your existing account to get started.`],
      action: { label: 'Sign in', url: `https://${site?.domain ?? 'nuxflow.app'}${input.role === 'member' ? '/account' : '/admin'}` },
    },
  }).catch(err => console.error('[invite] Email delivery failed:', err))
  const emailDelivery = await lastEmailOutcome(event, siteId, email, since)
  return { id: userId, name, email, role: input.role, pending: false, emailKind: 'added', emailDelivery }
}
