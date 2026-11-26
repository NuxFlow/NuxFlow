// Shared types for automatic scheduled backups and past backup snapshots.

export type BackupFrequency = 'daily' | 'weekly'

export interface BackupScheduleConfig {
  enabled: boolean
  frequency: BackupFrequency
  /** 0 (Sunday) – 6 (Saturday), used when frequency === 'weekly'. */
  dayOfWeek: number
  /** How many past backups to keep (1..30). */
  retentionCount: number
  lastRunAt: string | null
  lastError: string | null
}

export interface BackupSnapshotEntry {
  id: string
  filename: string
  sizeBytes: number
  createdAt: string
  trigger: 'scheduled' | 'manual'
}

export interface BackupScheduleResponse {
  schedule: BackupScheduleConfig
  snapshots: BackupSnapshotEntry[]
  r2Configured: boolean
}
