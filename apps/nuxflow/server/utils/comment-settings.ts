import { siteSettings } from '@nuxflow/db/schema'
import { and, eq, inArray } from 'drizzle-orm'
import type { Db } from './db'
import { createIsolateCache } from './isolate-cache'

export const COMMENTS_ENABLED_KEY = 'comments.enabled'
export const COMMENTS_AUTO_CLOSE_DAYS_KEY = 'comments.auto_close_days'
export const MAX_AUTO_CLOSE_DAYS = 3650

const commentSettingsCache = createIsolateCache<CommentSettings>(30_000)

export function clearCommentSettingsCache(siteId?: string): void {
  if (siteId) commentSettingsCache.delete(siteId)
  else commentSettingsCache.clear()
}

export interface CommentSettings {
  /** Site-wide switch. Defaults to true when unset so existing sites are unaffected. */
  enabled: boolean
  /** Automatically close new comments N days after publishedAt. 0 = never close. */
  autoCloseDays: number
}

export function parseAutoCloseDays(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.min(MAX_AUTO_CLOSE_DAYS, Math.floor(n))
}

export async function getCommentSettings(db: Db, siteId: string): Promise<CommentSettings> {
  const cached = commentSettingsCache.get(siteId)
  if (cached) return cached

  const rows = await db
    .select({ key: siteSettings.key, value: siteSettings.value })
    .from(siteSettings)
    .where(and(
      eq(siteSettings.siteId, siteId),
      inArray(siteSettings.key, [COMMENTS_ENABLED_KEY, COMMENTS_AUTO_CLOSE_DAYS_KEY]),
    ))

  const byKey = new Map(rows.map(r => [r.key, r.value]))
  const rawEnabled = byKey.get(COMMENTS_ENABLED_KEY)
  const enabled = rawEnabled !== false && rawEnabled !== 'false'
  const autoCloseDays = parseAutoCloseDays(byKey.get(COMMENTS_AUTO_CLOSE_DAYS_KEY))

  const result = { enabled, autoCloseDays }
  commentSettingsCache.set(siteId, result)
  return result
}

/**
 * Returns true when an item's publishedAt is at least `autoCloseDays` days in the past.
 * Accepts both ISO-8601 timestamps and SQLite's `YYYY-MM-DD HH:MM:SS` UTC format.
 */
export function isCommentsAutoClosed(
  publishedAt: string | null | undefined,
  autoCloseDays: number,
  now: number = Date.now(),
): boolean {
  if (autoCloseDays <= 0 || !publishedAt) return false
  const normalized = publishedAt.includes('T')
    ? publishedAt
    : `${publishedAt.replace(' ', 'T')}Z`
  const publishedMs = Date.parse(normalized)
  if (Number.isNaN(publishedMs)) return false
  return now - publishedMs >= autoCloseDays * 86_400_000
}
