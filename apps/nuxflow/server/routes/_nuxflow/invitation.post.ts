import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { siteInvitations, users } from '@nuxflow/db/schema'
import { roleWithArticle } from '@nuxflow/db/roles'
import { isForeignOriginRequest } from '../../utils/csrf'
import { useDb } from '../../utils/db'
import { rateLimit } from '../../utils/rate-limit'
import { requireSiteId } from '../../utils/site-context'
import { getSiteInfo } from '../../utils/site-info'
import { forbidden } from '../../utils/response'
import { writeAuditLog } from '../../utils/audit'
import { verifyInvitationLinkToken } from '../../utils/invite-email'
import { notifyInvitationOutcome } from '../../utils/invitation-events'
import type { InvitationLinkResult } from '../../../shared/lib/team-types'

const bodySchema = z.object({
  action: z.enum(['check', 'decline']),
  id: z.string().min(1).max(64),
  token: z.string().max(128),
})

// The "decline this invitation" link in an invitation email (invite-email.ts) lands on
// /invitation on the site's own address, which posts here. Declining takes a button press:
// mail scanners open every link in an email. The signed token is the proof — the link only
// ever went to the invitee's mailbox. Not under /api (TS2589), so it checks the origin itself.
export default defineEventHandler(async (event): Promise<InvitationLinkResult> => {
  if (isForeignOriginRequest(event)) throw forbidden('Only from this site')
  await rateLimit(event, { limit: 20, windowMs: 60_000, keyPrefix: 'invitation-link' })
  const siteId = requireSiteId(event)
  const body = await parseBody(event, bodySchema)
  if (!(await verifyInvitationLinkToken(body.token, siteId, body.id))) throw forbidden('This link is not valid.')

  const db = useDb(event)
  const invitation = await db.query.siteInvitations.findFirst({
    where: and(eq(siteInvitations.id, body.id), eq(siteInvitations.siteId, siteId)),
  })
  const site = await getSiteInfo(event, siteId)
  const siteName = site?.name ?? 'this site'
  // Accepted, withdrawn, declined already or expired and tidied away.
  if (!invitation || new Date(invitation.expiresAt).getTime() < Date.now()) return { status: 'gone', siteName }
  if (body.action === 'check') return { status: 'open', siteName, role: invitation.role }

  const deleted = await db.delete(siteInvitations)
    .where(and(eq(siteInvitations.id, invitation.id), eq(siteInvitations.siteId, siteId)))
    .returning({ id: siteInvitations.id })
  if (deleted.length === 0) return { status: 'gone', siteName }
  await writeAuditLog(event, invitation.userId, {
    action: 'decline',
    resource: 'user_invitation',
    resourceId: invitation.userId,
    before: { role: invitation.role },
  })
  const person = await db.query.users.findFirst({ where: eq(users.id, invitation.userId), columns: { email: true } })
  const who = person?.email ?? 'Someone'
  await notifyInvitationOutcome(event, {
    siteId,
    invitedBy: invitation.invitedBy,
    title: `${who} declined your invitation`,
    body: `${who} turned down the invitation to join as ${roleWithArticle(invitation.role)}.`,
  }).catch(err => console.error('[invitation] Telling the inviter failed:', err))
  return { status: 'declined', siteName }
})
