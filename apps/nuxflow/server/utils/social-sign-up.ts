import { getHeader } from 'h3'
import type { H3Event } from 'h3'
import { ulid } from 'ulid'
import { userSiteRoles } from '@nuxflow/db/schema'
import { useDb } from './db'
import { isAccountsHost } from './accounts-origin'
import { resolveSiteIdForHost } from './security-alerts'
import { isPublicRegistrationOpen } from './registration'
import { assertWithinPlan } from './hosting-plans'
import { clearCachedRole } from './role-cache'
import { recordMemberJoined } from './member-joined'

// Accounts made by signing in with Google or GitHub. Better Auth creates them on its own
// (the OAuth callback), outside api/public/auth/register.post.ts, so the site's "allow
// public registration" switch and the member role it gives are applied here, from its
// user-creation hook. Invites and restores create accounts in-process through sign-up/email,
// which never matches these paths, so they're untouched.

/** Better Auth endpoints that can create an account from a Google/GitHub identity. */
export function isSocialSignUpPath(path: string | undefined): boolean {
  return Boolean(path && (path.startsWith('/callback/') || path === '/sign-in/social'))
}

/**
 * The site a social sign-up joins, or null when it joins none (the accounts origin, where
 * the account is global and each site's join step checks that site's own switch). Throws
 * when the site doesn't accept new accounts.
 */
export async function socialSignUpSite(event: H3Event): Promise<string | null> {
  if (isAccountsHost(event)) return null
  const siteId = await resolveSiteIdForHost(useDb(event), getHeader(event, 'host') ?? '')
  if (!siteId) return null
  if (!(await isPublicRegistrationOpen(event, siteId))) {
    throw new Error('Registration is closed on this site. Ask the site\'s owner for an invitation.')
  }
  await assertWithinPlan(event, 'members', 1, siteId)
  return siteId
}

/** A new social account on a site's own domain becomes a member, as password sign-ups do. */
export async function addSocialSignUpMember(event: H3Event, siteId: string, userId: string): Promise<void> {
  await useDb(event).insert(userSiteRoles).values({ id: ulid(), userId, siteId, role: 'member' }).onConflictDoNothing()
  clearCachedRole(userId, siteId)
  recordMemberJoined(event, siteId, userId, 'social')
}
