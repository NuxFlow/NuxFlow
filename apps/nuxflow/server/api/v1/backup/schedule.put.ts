import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { parseBody } from '../../../utils/validate'
import { writeAuditLog } from '../../../utils/audit'
import { MAX_BACKUP_RETENTION, MIN_BACKUP_RETENTION, readBackupSchedule, writeBackupSchedule } from '../../../utils/backup-schedule'

const bodySchema = z.object({
  enabled: z.boolean(),
  frequency: z.enum(['daily', 'weekly']),
  dayOfWeek: z.number().int().min(0).max(6).default(0),
  retentionCount: z.number().int().min(MIN_BACKUP_RETENTION).max(MAX_BACKUP_RETENTION).default(7),
})

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const body = await parseBody(event, bodySchema)
  const db = useDb(event)

  const current = await readBackupSchedule(db, siteId)
  const updated = {
    ...current,
    enabled: body.enabled,
    frequency: body.frequency,
    dayOfWeek: body.dayOfWeek,
    retentionCount: body.retentionCount,
  }
  await writeBackupSchedule(db, siteId, updated)
  await writeAuditLog(event, userId, {
    action: 'update',
    resource: 'backup_schedule',
    resourceId: siteId,
    before: current,
    after: updated,
  })
  return { schedule: updated }
})
