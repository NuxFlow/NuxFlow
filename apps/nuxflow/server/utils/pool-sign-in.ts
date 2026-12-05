import type { H3Event } from 'h3'
import { and, desc, eq, gt, sql } from 'drizzle-orm'
import { accounts, passkeys, sessions, siteDirectory, sites, users } from '@nuxflow/db/schema'
import { useDb, type Db } from './db'
import { cleanInviteEmailDetails } from './invite-email'
import { emailLogTimestamp, lastEmailOutcome, type EmailDeliveryOutcome } from './email'
import { findOrCreateLocalAccount, sendLocalSetPasswordEmail, type AccountProvisioningStatus } from './user-provisioning'
import { consumeSiteAuthCode } from './site-auth'
import { isSuperAdminOnSite } from './permissions'
import { assertCompatibleProtocol } from './pool-admin'

/**
 * The control plane's side of signing in to sites in member pools (control-plane.ts).
 * Accounts and sign-in sessions exist only here, so a pool asks — over its private
 * `NuxflowControlPlane` service binding (server/pool-host/control-plane-entrypoint.ts) —
 * instead of reading this database:
 *
 * - redeemSignInCode(): the site sign-in handoff's one-time code (site-auth.ts) is used up
 *   here, exactly as for the control plane's own sites, and the pool gets who it was for.
 * - sessionStatus(): whether the sign-in a pool's site session hangs off is still valid.
 *   Pools ask at most once a minute per session, so signing out, a password reset or a
 *   deleted account reaches every pool within a minute — however the session ended.
 * - endSession(): "Sign out" on a pool site ends the sign-in here, for every site.
 */

export interface PoolSignInUser {
  id: string
  name: string
  email: string
  emailVerified: boolean
  image: string | null
  twoFactorEnabled?: boolean
  hasPasskey?: boolean
  /** Timestamp of the last credential password update (null if no password account). */
  credentialUpdatedAt?: string | null
}

export interface PoolSignInGrant {
  user: PoolSignInUser
  parentSessionId: string
  parentExpiresAt: string
  /** Super admin of the platform (the primary site) — a pool lets them act as one on its sites. */
  platformSuperAdmin: boolean
  /** Operator user id when this sign-in is an admin impersonation session. */
  impersonatedBy?: string | null
}

async function isPlatformSuperAdmin(db: Db, userId: string): Promise<boolean> {
  const [primary] = await db.select({ id: sites.id }).from(sites).where(eq(sites.isPrimary, true)).limit(1)
  return isSuperAdminOnSite(db, userId, primary?.id)
}

async function liveSession(db: Db, sessionId: string, userId: string) {
  const now = new Date().toISOString()
  const [row] = await db.select({ expiresAt: sessions.expiresAt, userId: sessions.userId }).from(sessions)
    .where(and(eq(sessions.id, sessionId), gt(sessions.expiresAt, now)))
    .limit(1)
  if (!row) return null
  if (row.userId === userId) return row
  // Operator impersonation binds the customer's site session to the super-admin's session.
  return (await isPlatformSuperAdmin(db, row.userId)) ? row : null
}

async function userStrongAuthFlags(db: Db, userId: string): Promise<{ twoFactorEnabled: boolean; hasPasskey: boolean; credentialUpdatedAt: string | null }> {
  const [userRow, pkRow, credRow] = await Promise.all([
    db.select({ twoFactorEnabled: users.twoFactorEnabled }).from(users).where(eq(users.id, userId)).limit(1),
    db.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.userId, userId)).limit(1),
    db.select({ updatedAt: accounts.updatedAt }).from(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, 'credential')))
      .orderBy(desc(accounts.updatedAt))
      .limit(1),
  ])
  return {
    twoFactorEnabled: Boolean(userRow[0]?.twoFactorEnabled),
    hasPasskey: Boolean(pkRow[0]),
    credentialUpdatedAt: credRow[0]?.updatedAt ? String(credRow[0].updatedAt) : null,
  }
}

export async function redeemSignInCode(db: Db, input: {
  protocol: number
  poolId: string
  code: string
  siteId: string
  redirectUri: string
}): Promise<PoolSignInGrant | null> {
  assertCompatibleProtocol(input.protocol)
  // Used up first, whatever happens next: a code is good for one attempt only.
  const grant = await consumeSiteAuthCode(db, input.code, input.siteId, input.redirectUri)
  if (!grant) return null
  if (!(await poolServesSite(db, input.poolId, input.siteId))) return null
  const parent = await liveSession(db, grant.parentSessionId, grant.userId)
  if (!parent) return null
  const [user] = await db.select({ id: users.id, name: users.name, email: users.email, emailVerified: users.emailVerified, image: users.image })
    .from(users).where(eq(users.id, grant.userId)).limit(1)
  if (!user) return null
  const flags = await userStrongAuthFlags(db, user.id)
  return {
    user: { ...user, image: user.image ?? null, ...flags },
    parentSessionId: grant.parentSessionId,
    parentExpiresAt: String(parent.expiresAt),
    platformSuperAdmin: await isPlatformSuperAdmin(db, user.id),
    impersonatedBy: grant.impersonatedBy ?? null,
  }
}

export interface SessionStatus {
  alive: boolean
  expiresAt: string | null
  platformSuperAdmin: boolean
  twoFactorEnabled?: boolean
  hasPasskey?: boolean
}

/**
 * Whether a sign-in is still valid. With `extendTo`, also slides it to at least that
 * time, as a site session's daily refresh does on the control plane's own sites.
 */
export async function sessionStatus(db: Db, input: { protocol: number; parentSessionId: string; userId: string; extendTo?: string }): Promise<SessionStatus> {
  assertCompatibleProtocol(input.protocol)
  const parent = await liveSession(db, input.parentSessionId, input.userId)
  if (!parent) return { alive: false, expiresAt: null, platformSuperAdmin: false }
  let expiresAt = String(parent.expiresAt)
  if (input.extendTo) {
    const requestedMs = Date.parse(input.extendTo)
    const maxAllowedMs = Date.now() + 7 * 86_400_000 + 60_000
    if (Number.isFinite(requestedMs) && requestedMs <= maxAllowedMs && input.extendTo > expiresAt) {
      await db.update(sessions).set({ expiresAt: input.extendTo, updatedAt: sql`(datetime('now'))` })
        .where(eq(sessions.id, input.parentSessionId))
      expiresAt = input.extendTo
    }
  }
  const [platformSuperAdmin, flags] = await Promise.all([
    isPlatformSuperAdmin(db, input.userId),
    userStrongAuthFlags(db, input.userId),
  ])
  return { alive: true, expiresAt, platformSuperAdmin, twoFactorEnabled: flags.twoFactorEnabled, hasPasskey: flags.hasPasskey }
}

// ── Inviting people to a pool's site (user-provisioning.ts) ───────────────────────────

/** Only for a site the calling pool really serves, per the router's directory. */
async function poolServesSite(db: Db, poolId: string, siteId: string): Promise<boolean> {
  const [listed] = await db.select({ hostname: siteDirectory.hostname }).from(siteDirectory)
    .where(and(eq(siteDirectory.poolId, poolId), eq(siteDirectory.poolSiteId, siteId)))
    .limit(1)
  return !!listed
}

/** findOrCreateUserAccount() for an invite on a pool's site: the account is made here. */
export async function provisionAccount(event: H3Event, input: { protocol: number; poolId: string; siteId: string; name: string; email: string }): Promise<{ user: PoolSignInUser; status: AccountProvisioningStatus }> {
  assertCompatibleProtocol(input.protocol)
  const db = useDb(event)
  if (!(await poolServesSite(db, input.poolId, input.siteId))) throw new Error('That site isn\'t in the calling pool.')
  const { userId, status } = await findOrCreateLocalAccount(event, { name: input.name, email: input.email })
  const [user] = await db.select({ id: users.id, name: users.name, email: users.email, emailVerified: users.emailVerified, image: users.image })
    .from(users).where(eq(users.id, userId)).limit(1)
  if (!user) throw new Error('The account wasn\'t found after creating it.')
  const flags = await userStrongAuthFlags(db, user.id)
  return { user: { ...user, image: user.image ?? null, ...flags }, status }
}

/**
 * The set-password email for an invite on a pool's site. Auth emails go out through the
 * primary site's email settings (the pool's site isn't in this database — see
 * resolveEmailSite in better-auth.ts), so that's where the outcome is logged.
 */
export async function sendSetPasswordEmailForPool(event: H3Event, input: { protocol: number; poolId: string; siteId: string; email: string; purpose: 'invite' | 'reset'; invite?: unknown }): Promise<{ emailDelivery: EmailDeliveryOutcome }> {
  assertCompatibleProtocol(input.protocol)
  const db = useDb(event)
  if (!(await poolServesSite(db, input.poolId, input.siteId))) throw new Error('That site isn\'t in the calling pool.')
  const since = emailLogTimestamp()
  // `invite` (protocol 3) comes from the pool: cleaned before any of it reaches an email.
  await sendLocalSetPasswordEmail(event, input.email, input.siteId, input.purpose === 'reset' ? 'reset' : 'invite', cleanInviteEmailDetails(input.invite))
  const [primary] = await db.select({ id: sites.id }).from(sites).where(eq(sites.isPrimary, true)).limit(1)
  const emailDelivery = primary
    ? await lastEmailOutcome(event, primary.id, input.email, since)
    : { sent: false as const, reason: 'No primary site to send from.' }
  return { emailDelivery }
}

/** Ends a sign-in everywhere (every site session on every site hangs off it). */
export async function endSession(db: Db, input: { protocol: number; parentSessionId: string; userId: string }): Promise<{ ended: boolean }> {
  assertCompatibleProtocol(input.protocol)
  const deleted = await db.delete(sessions)
    .where(and(eq(sessions.id, input.parentSessionId), eq(sessions.userId, input.userId)))
    .returning({ id: sessions.id })
  return { ended: deleted.length > 0 }
}
