import { getFallbackEnv } from '../utils/cf-env'
import { and, eq, isNull } from 'drizzle-orm'
import { siteSettings, sites } from '@nuxflow/db/schema'
import { useDb } from '../utils/db'
import { createSystemEvent } from '../utils/system-event'
import { errorMessage } from '../utils/errors'
import {
  BACKUP_SCHEDULE_KEY,
  createSiteBackupSnapshot,
  isBackupDue,
  normalizeBackupSchedule,
  writeBackupSchedule,
} from '../utils/backup-schedule'

const MAX_BACKUPS_PER_RUN = 15

export interface ScheduledBackupsResult {
  checked: number
  created: string[]
  failed: Array<{ siteId: string; error: string }>
}

/**
 * Nightly: runs automatic backups for every site whose `backup.schedule` is enabled and due.
 */
export const runScheduledBackups = async (now = new Date()): Promise<ScheduledBackupsResult> => {
  const db = useDb()
  const rows = await db.select({
    siteId: siteSettings.siteId,
    value: siteSettings.value,
    domain: sites.domain,
  })
    .from(siteSettings)
    .innerJoin(sites, eq(sites.id, siteSettings.siteId))
    .where(and(eq(siteSettings.key, BACKUP_SCHEDULE_KEY), eq(sites.status, 'active'), isNull(sites.moveState)))

  const due = rows
    .map(row => ({ row, config: normalizeBackupSchedule(row.value) }))
    .filter(({ config }) => isBackupDue(config, now))
    .sort((a, b) => (a.config.lastRunAt ?? '').localeCompare(b.config.lastRunAt ?? ''))

  const created: string[] = []
  const failed: Array<{ siteId: string; error: string }> = []

  for (const { row, config } of due) {
    if (created.length + failed.length >= MAX_BACKUPS_PER_RUN) break

    const event = createSystemEvent({ env: getFallbackEnv(), siteId: row.siteId, host: row.domain })
    try {
      await createSiteBackupSnapshot(event, row.siteId, 'scheduled', null)
      created.push(row.siteId)
    }
    catch (err) {
      const msg = errorMessage(err, String(err))
      console.error('[scheduled-backups] Failed for site:', row.siteId, msg)
      failed.push({ siteId: row.siteId, error: msg })
      await writeBackupSchedule(db, row.siteId, { ...config, lastError: msg }).catch(() => {})
    }
  }

  return { checked: rows.length, created, failed }
}
