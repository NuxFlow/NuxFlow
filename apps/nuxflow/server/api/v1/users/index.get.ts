import { defineEventHandler } from 'h3'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { userSiteRoles, sessions, siteInvitations, passkeys } from '@nuxflow/db/schema'
import { eq, inArray } from 'drizzle-orm'
import { requireSiteId } from '../../../utils/site-context'
import type { SiteUsersResponse } from '../../../../shared/lib/team-types'

export default defineEventHandler(async (event) => {
  await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)

  const roles = await db.query.userSiteRoles.findMany({
    where: eq(userSiteRoles.siteId, siteId),
    with: { user: { columns: { id: true, name: true, email: true, image: true, createdAt: true, emailVerified: true, twoFactorEnabled: true } } },
    limit: 1000,
  })

  const userRows = roles.filter(r => r.user)

  // Invitations to unclaimed accounts that haven't been accepted yet — no role row
  // exists for these until the invitee sets their password (see site_invitations).
  const invitations = await db.query.siteInvitations.findMany({
    where: eq(siteInvitations.siteId, siteId),
    with: { user: { columns: { id: true, name: true, email: true, image: true, createdAt: true } } },
    limit: 1000,
  })

  // "Pending" == invited but never accepted: either a pending invitation above, or a member
  // who has neither a session nor a verified email. Sessions alone weren't enough — signing
  // out deletes the session row, so a member who had signed out showed as "Pending" again.
  // Accepting an invite (setting a password from the emailed link) verifies the email.
  // A subquery, not a list of ids: D1 refuses more than 100 bound parameters, so an id list
  // broke this page once a site had ~100 people.
  const siteUserIdsSubquery = db.select({ id: userSiteRoles.userId }).from(userSiteRoles).where(eq(userSiteRoles.siteId, siteId))
  const [everLoggedIn, hasPasskeySet] = userRows.length > 0
    ? await Promise.all([
        db.selectDistinct({ userId: sessions.userId }).from(sessions)
          .where(inArray(sessions.userId, siteUserIdsSubquery))
          .then(rows => new Set(rows.map(s => s.userId))),
        db.selectDistinct({ userId: passkeys.userId }).from(passkeys)
          .where(inArray(passkeys.userId, siteUserIdsSubquery))
          .then(rows => new Set(rows.map(p => p.userId))),
      ])
    : [new Set<string>(), new Set<string>()]

  type UserRow = { id: string; name: string; email: string; image: string | null; createdAt: string }
  return {
    users: [
      ...userRows.map((r) => {
        const { emailVerified, twoFactorEnabled, ...user } = r.user!
        return {
          ...(user as UserRow),
          role: r.role,
          addedAt: r.createdAt,
          pending: !everLoggedIn.has(user.id) && !emailVerified,
          twoFactorEnabled: Boolean(twoFactorEnabled),
          hasPasskey: hasPasskeySet.has(user.id),
        }
      }),
      ...invitations.filter(i => i.user).map(i => ({
        ...(i.user as UserRow),
        role: i.role,
        addedAt: i.createdAt,
        pending: true,
        invitationExpiresAt: i.expiresAt,
        invitationExpired: new Date(i.expiresAt).getTime() < Date.now(),
        twoFactorEnabled: false,
        hasPasskey: false,
      })),
    ],
  } satisfies SiteUsersResponse
})
