import { and, asc, eq, inArray, isNotNull, isNull, lt, notInArray, or, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { outboundLinks, sites } from '@nuxflow/db/schema'
import { chunk } from '../../shared/lib/array'
import { useDb, type Db } from './db'
import { IN_LIST_CHUNK } from './db-helpers'
import { isSafeUrl, safeFetch } from './ssrf'

/**
 * Links from published pages to other websites, checked in the background (SEO audit C9).
 * Admin → SEO → Audit calls registerOutboundLinks() with every link it found, which adds
 * new ones and drops ones no page has any more; the hourly `outbound-link-check` task
 * (checkDueOutboundLinks()) fetches a few at a time and the next audit reports the broken
 * ones. Only links an audit has seen are checked, so a site nobody audits costs nothing.
 */

/** Working links are checked again after this long. */
export const RECHECK_OK_MS = 7 * 24 * 60 * 60 * 1000
/** A failing link is checked again after this long, before it's reported. */
export const RECHECK_FAILED_MS = 20 * 60 * 60 * 1000
/** Failed checks in a row before a link counts as broken. */
export const BROKEN_AFTER_FAILURES = 2
/** Links checked per task run (across every site), and at once. */
export const CHECK_BATCH = 120
const CHECK_CONCURRENCY = 6
/** At most this many links on one website per run, so no site gets a burst from us. */
const PER_HOST_PER_RUN = 3
const CHECK_TIMEOUT_MS = 8000
/** New links one audit adds, and old ones it removes, at most (D1's per-request query cap). */
const MAX_CHANGES_PER_AUDIT = 2000
const USER_AGENT = 'Mozilla/5.0 (compatible; NuxFlowLinkCheck/1.0)'

export interface OutboundLinkState {
  /** Why it's broken ("404", "no answer"…), or null while it works or hasn't been checked twice. */
  broken: string | null
  checked: boolean
}

/**
 * Brings the site's list of outbound links in line with what an audit found, and returns
 * each found link's state. `complete` is false when the audit couldn't read every page —
 * then nothing is removed, since a link missing from the list may be on a page it skipped.
 */
export async function registerOutboundLinks(
  db: Db,
  siteId: string,
  found: Iterable<string>,
  opts: { complete: boolean; ownHosts: string[] },
): Promise<Map<string, OutboundLinkState>> {
  const own = new Set(opts.ownHosts.filter(Boolean).map(h => h.toLowerCase()))
  const wanted = new Set<string>()
  for (const url of found) {
    if (!isSafeUrl(url)) continue
    const host = new URL(url).hostname.toLowerCase()
    if (own.has(host) || own.has(host.replace(/^www\./, ''))) continue
    wanted.add(url)
  }

  const existing = await db.select({ id: outboundLinks.id, url: outboundLinks.url, statusCode: outboundLinks.statusCode, error: outboundLinks.error, failures: outboundLinks.failures, checkedAt: outboundLinks.checkedAt })
    .from(outboundLinks)
    .where(eq(outboundLinks.siteId, siteId))
  const byUrl = new Map(existing.map(r => [r.url, r]))

  const added = [...wanted].filter(u => !byUrl.has(u)).slice(0, MAX_CHANGES_PER_AUDIT)
  // Four values a row: 20 rows stays under D1's 100 bound parameters.
  for (const part of chunk(added, 20)) {
    await db.insert(outboundLinks).values(part.map(url => ({ id: ulid(), siteId, url }))).onConflictDoNothing()
  }
  if (opts.complete) {
    const gone = existing.filter(r => !wanted.has(r.url)).map(r => r.id).slice(0, MAX_CHANGES_PER_AUDIT)
    for (const part of chunk(gone, IN_LIST_CHUNK)) {
      await db.delete(outboundLinks).where(and(eq(outboundLinks.siteId, siteId), inArray(outboundLinks.id, part)))
    }
  }

  const states = new Map<string, OutboundLinkState>()
  for (const url of wanted) {
    const row = byUrl.get(url)
    states.set(url, {
      checked: Boolean(row?.checkedAt),
      broken: row && row.failures >= BROKEN_AFTER_FAILURES ? brokenReason(row.statusCode, row.error) : null,
    })
  }
  return states
}

function brokenReason(status: number | null, error: string | null): string {
  if (status === 404 || status === 410) return 'page not found'
  if (status) return `error ${status}`
  return error || 'no answer'
}

export interface LinkCheckResult { statusCode: number | null; error: string | null; ok: boolean }

/**
 * Fetches one link. HEAD first, then GET where a site refuses HEAD. Statuses that mean
 * "bots not welcome" (401, 403, 429) count as working: a person can still follow the link,
 * and reporting every site behind a bot wall would bury the real problems.
 */
export async function checkOutboundLink(url: string, fetcher: typeof safeFetch = safeFetch): Promise<LinkCheckResult> {
  const attempt = async (method: 'HEAD' | 'GET') => {
    const res = await fetcher(url, { method, headers: { 'user-agent': USER_AGENT, accept: '*/*' }, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) })
    // Only the status matters; don't download the page.
    await res.body?.cancel().catch(() => {})
    return res.status
  }
  try {
    let status = await attempt('HEAD')
    if (status === 400 || status === 403 || status === 404 || status === 405 || status === 501) status = await attempt('GET')
    const ok = status < 400 || status === 401 || status === 403 || status === 429
    return { statusCode: status, error: null, ok }
  } catch (err) {
    const name = (err as Error)?.name
    const error = name === 'TimeoutError' || name === 'AbortError' ? 'no answer in time' : 'could not connect'
    return { statusCode: null, error, ok: false }
  }
}

/** The hourly task: checks the links that are due, a few per website, across every site. */
export async function checkDueOutboundLinks(db: Db = useDb(), fetcher: typeof safeFetch = safeFetch) {
  const now = Date.now()
  const okBefore = new Date(now - RECHECK_OK_MS).toISOString()
  const failedBefore = new Date(now - RECHECK_FAILED_MS).toISOString()
  const closed = db.select({ id: sites.id }).from(sites).where(or(eq(sites.status, 'suspended'), isNotNull(sites.moveState)))
  const candidates = await db.select({ id: outboundLinks.id, siteId: outboundLinks.siteId, url: outboundLinks.url, failures: outboundLinks.failures })
    .from(outboundLinks)
    .where(and(
      or(
        isNull(outboundLinks.checkedAt),
        and(eq(outboundLinks.failures, 0), lt(outboundLinks.checkedAt, okBefore)),
        and(sql`${outboundLinks.failures} > 0`, lt(outboundLinks.checkedAt, failedBefore)),
      ),
      notInArray(outboundLinks.siteId, closed),
    ))
    // Never-checked first (NULL sorts first in SQLite), then the longest waiting.
    .orderBy(asc(outboundLinks.checkedAt))
    .limit(CHECK_BATCH * 3)

  const perHost = new Map<string, number>()
  const due = candidates.filter((c) => {
    const host = new URL(c.url).hostname
    const n = perHost.get(host) ?? 0
    if (n >= PER_HOST_PER_RUN) return false
    perHost.set(host, n + 1)
    return true
  }).slice(0, CHECK_BATCH)

  let ok = 0
  let failed = 0
  for (const group of chunk(due, CHECK_CONCURRENCY)) {
    const results = await Promise.all(group.map(async link => ({ link, result: await checkOutboundLink(link.url, fetcher) })))
    const checkedAt = new Date().toISOString()
    for (const { link, result } of results) {
      if (result.ok) ok++
      else failed++
      await db.update(outboundLinks)
        .set({ statusCode: result.statusCode, error: result.error, failures: result.ok ? 0 : link.failures + 1, checkedAt })
        .where(and(eq(outboundLinks.siteId, link.siteId), eq(outboundLinks.id, link.id)))
    }
  }
  return { checked: due.length, ok, failed }
}
