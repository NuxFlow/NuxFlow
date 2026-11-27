import { defineEventHandler } from 'h3'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { getCfBindings } from '../../../utils/cf-env'
import { readBackupSchedule, readBackupSnapshots, toSnapshotEntry } from '../../../utils/backup-schedule'
import type { BackupScheduleResponse } from '../../../../shared/lib/backup-schedule-types'

export default defineEventHandler(async (event): Promise<BackupScheduleResponse> => {
  await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const db = useDb(event)
  const [schedule, snapshots] = await Promise.all([
    readBackupSchedule(db, siteId),
    readBackupSnapshots(db, siteId),
  ])
  return {
    schedule,
    snapshots: snapshots.map(toSnapshotEntry),
    r2Configured: getCfBindings(event).r2 !== null,
  }
})
