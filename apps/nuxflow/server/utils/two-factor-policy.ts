import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { passkeys, users } from '@nuxflow/db/schema'
import { roleAtLeast, type Role } from '@nuxflow/db/roles'
import type { Db } from './db'
import { isDemoMode } from './demo-mode'
import { resolveBooleanSetting } from './settings'

export const REQUIRE_STAFF_2FA_KEY = 'auth.require_staff_2fa'

/**
 * True when the user has either TOTP two-step sign-in enabled or at least one
 * registered passkey.
 */
export async function hasStrongAuth(db: Db, userId: string): Promise<boolean> {
  const [user, pk] = await Promise.all([
    db.query.users.findFirst({ where: eq(users.id, userId), columns: { twoFactorEnabled: true } }),
    db.query.passkeys.findFirst({ where: eq(passkeys.userId, userId), columns: { id: true } }),
  ])
  return Boolean(user?.twoFactorEnabled) || Boolean(pk)
}

/**
 * True when the current site requires editors and above (editor, admin, super_admin)
 * to have two-step sign-in or a passkey configured before using the admin API.
 */
export async function isStaff2faRequired(event: H3Event, role: Role): Promise<boolean> {
  if (!roleAtLeast(role, 'editor') || isDemoMode(event)) return false
  return resolveBooleanSetting(event, REQUIRE_STAFF_2FA_KEY)
}
