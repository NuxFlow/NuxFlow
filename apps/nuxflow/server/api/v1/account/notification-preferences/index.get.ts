import { defineEventHandler } from 'h3'
import { and, eq } from 'drizzle-orm'
import { notificationPreferences } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { isTeamRole, requireSiteUser, roleAtLeast } from '../../../../utils/permissions'
import { NOTIFICATION_TYPES } from '../../../../utils/notify'
import { requireSiteId } from '../../../../utils/site-context'
import type { NotificationPreferencesResponse } from '../../../../../shared/lib/accounts-types'

/** The caller's delivery preferences on this site, one entry per type relevant to their role. */
export default defineEventHandler(async (event) => {
  const { userId, role } = await requireSiteUser(event)
  const db = useDb(event)
  const siteId = requireSiteId(event)

  const rows = await db.query.notificationPreferences.findMany({
    where: and(eq(notificationPreferences.userId, userId), eq(notificationPreferences.siteId, siteId)),
  })
  const saved = new Map(rows.map(r => [r.type, r]))

  return {
    preferences: Object.entries(NOTIFICATION_TYPES)
      .filter(([, def]) => !def.minRole || (def.minRole === 'member' ? roleAtLeast(role, def.minRole) : (isTeamRole(role) && roleAtLeast(role, def.minRole))))
      .map(([type, def]) => ({
        type,
        label: def.label,
        description: def.description,
        email: def.mandatoryEmail ? true : (saved.get(type)?.email ?? def.email),
        push: saved.get(type)?.push ?? def.push,
        emailLocked: !!def.mandatoryEmail,
      })),
  } satisfies NotificationPreferencesResponse
})
