import type { H3Event } from 'h3'
import { sql } from 'drizzle-orm'
import { notFoundLogs } from '@nuxflow/db/schema'
import { useDb, type Db } from './db'
import { waitUntil } from './cf-env'
import { createCounterBuffer } from './counter-buffer'
import { rawRows } from './search'
import type { NotFoundEntry } from '../../shared/lib/seo-types'

const MAX_LOG_PATH_LEN = 300
const MAX_SITE_ENTRIES = 500
// 4 bound params per row; D1 allows 100 per statement.
const ROWS_PER_STATEMENT = 20

function normalizeNotFoundPath(raw: string): string {
  const noQuery = raw.trim().split('?')[0]!.split('#')[0]!
  const withSlash = noQuery.startsWith('/') ? noQuery : `/${noQuery}`
  const trimmed = withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : withSlash
  return trimmed.toLowerCase()
}

// Common vulnerability-scanner / asset paths that create noise rather than actionable 404s.
const IGNORED_PATH_RE = /^\/(?:api|admin|_nuxt|_nuxflow|cdn-cgi|wp-admin|wp-content|wp-includes|wp-login|xmlrpc|phpmyadmin|\.well-known|\.git|\.env)|\.(?:php|asp|aspx|jsp|env|git|sql|bak|map|ico|png|jpg|jpeg|gif|webp|svg|css|js|woff2?|ttf|eot)$/i

/** Whether a missing path is worth recording for a site admin to redirect. */
export function isLoggableNotFoundPath(rawPath: string): boolean {
  const path = normalizeNotFoundPath(rawPath)
  if (!path || path === '/' || path.length > MAX_LOG_PATH_LEN) return false
  if (IGNORED_PATH_RE.test(path)) return false
  return true
}

interface PendingNotFoundHit {
  siteId: string
  path: string
  hits: number
  lastReferer: string | null
}

const pending404s = createCounterBuffer<PendingNotFoundHit>({ flushIntervalMs: 60_000, maxPending: 100 })

/**
 * Buffers a 404 hit in-isolate and flushes batched multi-row upserts to D1 via waitUntil.
 * Avoids a primary D1 write (and top-500 trim) on every individual 404.
 */
export function queueNotFoundHit(
  event: H3Event,
  siteId: string,
  rawPath: string,
  referer?: string | null,
): void {
  if (!isLoggableNotFoundPath(rawPath)) return
  const path = normalizeNotFoundPath(rawPath)
  const cleanReferer = referer?.trim() ? referer.trim().slice(0, 500) : null
  const due = pending404s.add(
    `${siteId}|${path}`,
    () => ({ siteId, path, hits: 0, lastReferer: cleanReferer }),
    (entry) => {
      entry.hits++
      if (cleanReferer) entry.lastReferer = cleanReferer
    },
  )
  if (!due) return
  waitUntil(event, flushNotFoundHits(useDb(event), pending404s.take()).catch((err) => {
    console.error('[404-log] Failed to flush 404 hits:', err)
  }))
}

export async function flushNotFoundHits(db: Db, batch: PendingNotFoundHit[]): Promise<void> {
  for (let i = 0; i < batch.length; i += ROWS_PER_STATEMENT) {
    await db.insert(notFoundLogs)
      .values(batch.slice(i, i + ROWS_PER_STATEMENT))
      .onConflictDoUpdate({
        target: [notFoundLogs.siteId, notFoundLogs.path],
        set: {
          hits: sql`${notFoundLogs.hits} + excluded.hits`,
          lastReferer: sql`COALESCE(excluded.last_referer, ${notFoundLogs.lastReferer})`,
          lastSeenAt: sql`(datetime('now'))`,
        },
      })
  }
}

/**
 * Records a 404 hit for a site (atomic upsert). Best-effort — never throws into a public
 * response. Trimming to MAX_SITE_ENTRIES is handled nightly by `pruneNotFoundLogs()`.
 */
export async function recordNotFoundHit(
  db: Db,
  siteId: string,
  rawPath: string,
  referer?: string | null,
): Promise<void> {
  if (!isLoggableNotFoundPath(rawPath)) return
  const path = normalizeNotFoundPath(rawPath)
  const cleanReferer = referer?.trim() ? referer.trim().slice(0, 500) : null
  try {
    await db.run(sql`
      INSERT INTO not_found_logs (site_id, path, hits, last_referer)
      VALUES (${siteId}, ${path}, 1, ${cleanReferer})
      ON CONFLICT(site_id, path) DO UPDATE SET
        hits = hits + 1,
        last_referer = COALESCE(excluded.last_referer, not_found_logs.last_referer),
        last_seen_at = datetime('now')
    `)
  }
  catch (err) {
    console.error('[404-log] Failed to record 404 hit:', err)
  }
}

/** Trims each site with > MAX_SITE_ENTRIES 404 rows down to its top MAX_SITE_ENTRIES. */
export async function pruneNotFoundLogs(db: Db): Promise<number> {
  const over = await db.run(sql`
    SELECT site_id FROM not_found_logs
    GROUP BY site_id HAVING count(*) > ${MAX_SITE_ENTRIES}
  `)
  let trimmed = 0
  for (const row of rawRows(over)) {
    const siteId = String(row.site_id ?? '')
    if (!siteId) continue
    const res = await db.run(sql`
      DELETE FROM not_found_logs
      WHERE site_id = ${siteId}
        AND path NOT IN (
          SELECT path FROM not_found_logs
          WHERE site_id = ${siteId}
          ORDER BY hits DESC, last_seen_at DESC
          LIMIT ${MAX_SITE_ENTRIES}
        )
    `)
    trimmed += Number((res as { meta?: { changes?: number } }).meta?.changes ?? 0)
  }
  return trimmed
}

/** Lists a site's logged 404s, most-hit first. */
export async function listNotFoundLogs(db: Db, siteId: string, limit = 100): Promise<NotFoundEntry[]> {
  try {
    const res = await db.run(sql`
      SELECT path, hits, last_referer, first_seen_at, last_seen_at
      FROM not_found_logs
      WHERE site_id = ${siteId}
      ORDER BY hits DESC, last_seen_at DESC
      LIMIT ${limit}
    `)
    return rawRows(res).map(r => ({
      path: String(r.path ?? ''),
      hits: Number(r.hits ?? 0),
      lastReferer: r.last_referer ? String(r.last_referer) : null,
      firstSeenAt: String(r.first_seen_at ?? ''),
      lastSeenAt: String(r.last_seen_at ?? ''),
    }))
  }
  catch {
    return []
  }
}

/** Removes one path from the 404 log (e.g. dismissed or redirected). */
export async function dismissNotFoundPath(db: Db, siteId: string, rawPath: string): Promise<void> {
  const path = normalizeNotFoundPath(rawPath)
  try {
    await db.run(sql`DELETE FROM not_found_logs WHERE site_id = ${siteId} AND path = ${path}`)
  }
  catch {
    // Best-effort.
  }
}

/** Clears all logged 404s for a site. */
export async function clearNotFoundLogs(db: Db, siteId: string): Promise<void> {
  try {
    await db.run(sql`DELETE FROM not_found_logs WHERE site_id = ${siteId}`)
  }
  catch {
    // Best-effort.
  }
}
