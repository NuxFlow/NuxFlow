import { defineEventHandler, getRouterParam } from 'h3'
import { eq } from 'drizzle-orm'
import { twoFactors, users } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { assertNotSelfTarget, requireSuperAdmin } from '../../../../utils/permissions'
import { requireControlPlane } from '../../../../utils/control-plane'
import { buildAuditLogInsert, batchWithAudit } from '../../../../utils/audit'
import { alertInBackground } from '../../../../utils/security-alerts'

/**
 * Super-admin recovery path for a user who lost both their authenticator app and backup
 * codes. Clears their TOTP secret/backup codes, turns off twoFactorEnabled, audits the
 * action, and emails/notifies the user.
 */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  const { userId } = await requireSuperAdmin(event)
  const targetId = getRouterParam(event, 'id')!
  assertNotSelfTarget(targetId, userId, 'Turn off your own two-step sign-in from your account page')

  const db = useDb(event)
  const target = await db.query.users.findFirst({
    where: eq(users.id, targetId),
    columns: { id: true, twoFactorEnabled: true },
  })
  if (!target) throw notFound('User not found')

  const wasEnabled = Boolean(target.twoFactorEnabled)
  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'reset_two_factor',
    resource: 'user',
    resourceId: targetId,
    before: { twoFactorEnabled: wasEnabled },
    after: { twoFactorEnabled: false },
  })

  await batchWithAudit(db, [
    db.delete(twoFactors).where(eq(twoFactors.userId, targetId)),
    db.update(users).set({ twoFactorEnabled: false }).where(eq(users.id, targetId)),
  ], auditInsert)

  if (wasEnabled) {
    alertInBackground(
      event,
      targetId,
      'security.two_factor',
      'Two-step sign-in was reset by an administrator',
      'An administrator turned off two-step sign-in on your account. If you did not ask for help regaining access, sign in immediately and turn it back on.',
    )
  }

  return { success: true, wasEnabled }
})
