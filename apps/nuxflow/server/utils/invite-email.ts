import { AsyncLocalStorage } from 'node:async_hooks'
import { getRequestURL } from 'h3'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { siteInvitations, users, verifications } from '@nuxflow/db/schema'
import { ASSIGNABLE_ROLES, roleWithArticle, type AssignableRole } from '@nuxflow/db/roles'
import type { Db } from './db'
import { INVITATION_TTL_DAYS } from './invitations'
import { signLink, verifyLink } from './signed-links'

/**
 * What an invitation email says beyond "you've been invited": who sent it, as what, the
 * name the inviter typed (not whatever name an existing account carries — someone who
 * pre-registered the address chose that one), and a link to turn it down.
 */
export interface InviteEmailDetails {
  name?: string
  inviterName?: string
  role?: AssignableRole
  declineUrl?: string
}

// The invitation email is Better Auth's password-reset email (sendResetPassword in
// better-auth.ts), sent by an in-process requestPasswordReset() call that can't carry
// extra fields. These details ride along beside that call instead — and their presence is
// what tells the hook the email is a real invitation this app sent, as opposed to a
// visitor asking /request-password-reset for a link with `purpose=invite` on it.
const inviteEmailContext = new AsyncLocalStorage<InviteEmailDetails>()

export function runWithInviteEmail<T>(details: InviteEmailDetails, fn: () => Promise<T>): Promise<T> {
  return inviteEmailContext.run(details, fn)
}

export function currentInviteEmail(): InviteEmailDetails | undefined {
  return inviteEmailContext.getStore()
}

/** How long an invitation's set-password link works: as long as the invitation itself. */
export const INVITE_LINK_TTL_MS = INVITATION_TTL_DAYS * 86_400_000

/** Cleans details that arrived over RPC from a pool before they reach an email. */
export function cleanInviteEmailDetails(raw: unknown): InviteEmailDetails {
  if (!raw || typeof raw !== 'object') return {}
  const r = raw as Record<string, unknown>
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 100) : undefined)
  const role = (ASSIGNABLE_ROLES as readonly unknown[]).includes(r.role) ? r.role as AssignableRole : undefined
  let declineUrl: string | undefined
  if (typeof r.declineUrl === 'string' && r.declineUrl.length < 600) {
    try {
      const url = new URL(r.declineUrl)
      if ((url.protocol === 'https:' || url.protocol === 'http:') && url.pathname === '/invitation') declineUrl = url.toString()
    }
    catch { /* not a URL — left out */ }
  }
  return { name: text(r.name), inviterName: text(r.inviterName), role, declineUrl }
}

export function invitationLinkToken(siteId: string, invitationId: string): Promise<string> {
  return signLink('site-invitation', 'decline', siteId, invitationId)
}

export function verifyInvitationLinkToken(token: unknown, siteId: string, invitationId: string): Promise<boolean> {
  return verifyLink(token, 'site-invitation', 'decline', siteId, invitationId)
}

/**
 * The details for an invitation email about a pending invitation: role and decline link
 * from the stored invitation (its id stays the same across re-invites, so an older email's
 * link keeps working), the inviter's name from their account. The decline page is on the
 * site's own address — the request inviting someone arrives there.
 */
export async function invitationEmailDetails(
  event: H3Event,
  db: Db,
  opts: { siteId: string; userId: string; inviterId: string | null; name?: string },
): Promise<InviteEmailDetails> {
  const [invitation, inviter] = await Promise.all([
    db.query.siteInvitations.findFirst({
      where: and(eq(siteInvitations.userId, opts.userId), eq(siteInvitations.siteId, opts.siteId)),
      columns: { id: true, role: true },
    }),
    opts.inviterId ? db.query.users.findFirst({ where: eq(users.id, opts.inviterId), columns: { name: true } }) : null,
  ])
  const details: InviteEmailDetails = { name: opts.name, inviterName: inviter?.name || undefined, role: invitation?.role }
  if (invitation) {
    const params = new URLSearchParams({ id: invitation.id, token: await invitationLinkToken(opts.siteId, invitation.id) })
    details.declineUrl = `${event.context.publicOrigin ?? getRequestURL(event).origin}/invitation?${params}`
  }
  return details
}

/**
 * Makes an invitation's set-password link (Better Auth's reset token, stored as a plain
 * `reset-password:<token>` verification row) last as long as the invitation instead of
 * Better Auth's one hour. Only ever called for an invitation this app sent.
 */
export async function lengthenInviteLink(db: Db, token: string): Promise<void> {
  await db.update(verifications)
    .set({ expiresAt: new Date(Date.now() + INVITE_LINK_TTL_MS).toISOString() })
    .where(eq(verifications.identifier, `reset-password:${token}`))
}

/**
 * Subject and body of an invitation email. Without `invite` (a visitor asked for a reset
 * link with `purpose=invite` on it) it keeps the plain one-hour wording.
 */
export function invitationEmailContent(opts: { siteName: string; accountName: string; invite: InviteEmailDetails | undefined; url: string }) {
  const { siteName, invite } = opts
  const asRole = invite?.role ? ` as ${roleWithArticle(invite.role)}` : ''
  const expiry = invite ? `This link works for ${INVITATION_TTL_DAYS} days.` : 'This link expires in 1 hour.'
  return {
    subject: invite?.inviterName ? `${invite.inviterName} invited you to ${siteName}` : `You've been invited to ${siteName}`,
    template: {
      heading: `You've been invited to ${siteName}`,
      preheader: `Set your password to accept. ${expiry}`,
      paragraphs: [
        // The name the inviter typed, not the account's: someone who pre-registered this
        // address chose that one.
        `Hi ${invite?.name || opts.accountName},`,
        invite?.inviterName
          ? `${invite.inviterName} has invited you to join ${siteName}${asRole}.`
          : `You've been invited to join ${siteName}${asRole}.`,
        `Choose a password to accept the invitation and sign in. ${expiry} If it runs out, ask whoever invited you to send it again.`,
      ],
      action: { label: 'Accept invitation', url: opts.url },
      ...(invite?.declineUrl && { secondaryLink: { label: 'No thanks — decline this invitation', url: invite.declineUrl } }),
      footnote: "If you weren't expecting this, you can ignore it — nothing changes unless you use the link.",
    },
  }
}
