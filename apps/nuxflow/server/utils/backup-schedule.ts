import type { H3Event } from 'h3'
import { and, eq, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { strToU8, zipSync } from 'fflate'
import { siteSettings } from '@nuxflow/db/schema'
import { useDb, type Db } from './db'
import { buildBackup } from './backup'
import { getCfBindings } from './cf-env'
import { writeAuditLog } from './audit'
import { checkPlanLimit, planLimitMessage } from './hosting-plans'
import { forbidden } from './response'
import { utcDay } from './utc-day'
import type { BackupScheduleConfig, BackupSnapshotEntry } from '../../shared/lib/backup-schedule-types'

export const BACKUP_SCHEDULE_KEY = 'backup.schedule'
export const BACKUP_SNAPSHOTS_KEY = 'backup.snapshots'
export const MIN_BACKUP_RETENTION = 1
export const MAX_BACKUP_RETENTION = 30

export interface StoredBackupSnapshot extends BackupSnapshotEntry {
  r2Key: string
}

export const DEFAULT_BACKUP_SCHEDULE: BackupScheduleConfig = {
  enabled: false,
  frequency: 'weekly',
  dayOfWeek: 0,
  retentionCount: 7,
  lastRunAt: null,
  lastError: null,
}

export function normalizeBackupSchedule(raw: unknown): BackupScheduleConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_BACKUP_SCHEDULE }
  const obj = raw as Partial<BackupScheduleConfig>
  const frequency = obj.frequency === 'daily' || obj.frequency === 'weekly' ? obj.frequency : 'weekly'
  const dayOfWeek = typeof obj.dayOfWeek === 'number' && Number.isInteger(obj.dayOfWeek) && obj.dayOfWeek >= 0 && obj.dayOfWeek <= 6
    ? obj.dayOfWeek
    : 0
  const retentionCount = typeof obj.retentionCount === 'number' && Number.isInteger(obj.retentionCount)
    ? Math.min(MAX_BACKUP_RETENTION, Math.max(MIN_BACKUP_RETENTION, obj.retentionCount))
    : 7
  return {
    enabled: obj.enabled === true,
    frequency,
    dayOfWeek,
    retentionCount,
    lastRunAt: typeof obj.lastRunAt === 'string' ? obj.lastRunAt : null,
    lastError: typeof obj.lastError === 'string' ? obj.lastError : null,
  }
}

export async function readBackupSchedule(db: Db, siteId: string): Promise<BackupScheduleConfig> {
  const [row] = await db.select({ value: siteSettings.value })
    .from(siteSettings)
    .where(and(eq(siteSettings.siteId, siteId), eq(siteSettings.key, BACKUP_SCHEDULE_KEY)))
    .limit(1)
  return normalizeBackupSchedule(row?.value)
}

export async function writeBackupSchedule(db: Db, siteId: string, config: BackupScheduleConfig): Promise<void> {
  const [existing] = await db.select({ id: siteSettings.id })
    .from(siteSettings)
    .where(and(eq(siteSettings.siteId, siteId), eq(siteSettings.key, BACKUP_SCHEDULE_KEY)))
    .limit(1)
  if (existing) {
    await db.update(siteSettings)
      .set({ value: config, updatedAt: sql`(datetime('now'))` })
      .where(and(eq(siteSettings.id, existing.id), eq(siteSettings.siteId, siteId)))
  }
  else {
    await db.insert(siteSettings).values({ id: ulid(), siteId, key: BACKUP_SCHEDULE_KEY, value: config })
  }
}

export async function readBackupSnapshots(db: Db, siteId: string): Promise<StoredBackupSnapshot[]> {
  const [row] = await db.select({ value: siteSettings.value })
    .from(siteSettings)
    .where(and(eq(siteSettings.siteId, siteId), eq(siteSettings.key, BACKUP_SNAPSHOTS_KEY)))
    .limit(1)
  if (!Array.isArray(row?.value)) return []
  return (row.value as StoredBackupSnapshot[]).filter(
    s => s && typeof s.id === 'string' && typeof s.r2Key === 'string' && typeof s.filename === 'string',
  )
}

export async function writeBackupSnapshots(db: Db, siteId: string, list: StoredBackupSnapshot[]): Promise<void> {
  const [existing] = await db.select({ id: siteSettings.id })
    .from(siteSettings)
    .where(and(eq(siteSettings.siteId, siteId), eq(siteSettings.key, BACKUP_SNAPSHOTS_KEY)))
    .limit(1)
  if (existing) {
    await db.update(siteSettings)
      .set({ value: list, updatedAt: sql`(datetime('now'))` })
      .where(and(eq(siteSettings.id, existing.id), eq(siteSettings.siteId, siteId)))
  }
  else {
    await db.insert(siteSettings).values({ id: ulid(), siteId, key: BACKUP_SNAPSHOTS_KEY, value: list })
  }
}

export function toSnapshotEntry(s: StoredBackupSnapshot): BackupSnapshotEntry {
  return {
    id: s.id,
    filename: s.filename,
    sizeBytes: s.sizeBytes,
    createdAt: s.createdAt,
    trigger: s.trigger,
  }
}

/** True when a site's scheduled backup should run at `now` (UTC). */
export function isBackupDue(config: BackupScheduleConfig, now = new Date()): boolean {
  if (!config.enabled) return false
  const lastMs = config.lastRunAt ? Date.parse(config.lastRunAt) : Number.NaN
  const elapsedHours = Number.isNaN(lastMs) ? Infinity : (now.getTime() - lastMs) / 3_600_000
  if (config.frequency === 'daily') {
    return elapsedHours >= 20
  }
  // Weekly: run on the configured UTC dayOfWeek (if not already run within 6 days), or
  // catch up on any subsequent day if overdue >= 7 days so sites #16+ aren't starved.
  return (now.getUTCDay() === config.dayOfWeek && elapsedHours >= 24 * 6) || elapsedHours >= 24 * 7
}

/**
 * Builds a restorable `.zip` snapshot (`backup.json`, without secrets) and stores it in R2
 * under `_private/<siteId>/backups/<id>.zip`, pruning snapshots beyond `retentionCount`.
 */
export async function createSiteBackupSnapshot(
  event: H3Event,
  siteId: string,
  trigger: 'scheduled' | 'manual',
  actorUserId: string | null,
): Promise<BackupSnapshotEntry> {
  const { r2 } = getCfBindings(event)
  if (!r2) {
    throw conflict('Automatic backups require an R2 bucket (MEDIA_BUCKET binding in wrangler.toml).')
  }

  const db = useDb(event)
  const backup = await buildBackup(event, siteId, { includeSecrets: false })
  const zipBytes = zipSync({
    'backup.json': strToU8(JSON.stringify(backup)),
  }, { level: 1 })

  const id = ulid()
  const nowIso = new Date().toISOString()
  const filename = `nuxflow-backup-${utcDay()}-${id.slice(-6).toLowerCase()}.zip`
  const r2Key = `_private/${siteId}/backups/${id}.zip`

  const room = await checkPlanLimit(db, siteId, 'storage', zipBytes.byteLength)
  if (!room.allowed) {
    throw forbidden(planLimitMessage('storage', room.max ?? 0), { code: 'plan_limit', limit: 'storage', used: room.used, max: room.max })
  }

  await r2.put(r2Key, zipBytes, {
    httpMetadata: { contentType: 'application/zip' },
    customMetadata: { siteId, trigger, createdAt: nowIso },
  })

  const schedule = await readBackupSchedule(db, siteId)
  const existing = await readBackupSnapshots(db, siteId)
  const entry: StoredBackupSnapshot = {
    id,
    filename,
    r2Key,
    sizeBytes: zipBytes.byteLength,
    createdAt: nowIso,
    trigger,
  }

  const combined = [entry, ...existing]
  const kept = combined.slice(0, schedule.retentionCount)
  const dropped = combined.slice(schedule.retentionCount)
  if (dropped.length) {
    await r2.delete(dropped.map(old => old.r2Key)).catch(err => console.error('[backup-schedule] Failed to delete expired backups:', err))
  }

  await writeBackupSnapshots(db, siteId, kept)
  await writeBackupSchedule(db, siteId, { ...schedule, lastRunAt: nowIso, lastError: null })

  await writeAuditLog(event, actorUserId, {
    action: 'export',
    resource: 'site',
    resourceId: siteId,
    after: { snapshotId: id, trigger, sizeBytes: zipBytes.byteLength },
  })

  return toSnapshotEntry(entry)
}

export async function deleteBackupSnapshot(event: H3Event, siteId: string, snapshotId: string): Promise<boolean> {
  const db = useDb(event)
  const existing = await readBackupSnapshots(db, siteId)
  const target = existing.find(s => s.id === snapshotId)
  if (!target) return false

  const { r2 } = getCfBindings(event)
  if (r2 && target.r2Key.startsWith(`_private/${siteId}/backups/`)) {
    await r2.delete(target.r2Key).catch(err => console.error('[backup-schedule] R2 delete failed:', target.r2Key, err))
  }

  await writeBackupSnapshots(db, siteId, existing.filter(s => s.id !== snapshotId))
  return true
}
