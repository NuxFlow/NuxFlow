import { getRequestHeader } from 'h3'
import type { H3Event } from 'h3'
import { getAnalyticsEngine } from './cf-env'
import { isPageCachePath } from './page-cache'
import { detectCrawler, isNoindexPath } from './seo'
import { createIsolateCache } from './isolate-cache'
import { AI_REFERRER_HOSTS, AI_UTM_SOURCES, groupAiReferrals } from '../../shared/lib/ai-referrers'
import { ANALYTICS_RANGES, type AnalyticsFilters, type AnalyticsRange, type SiteAnalytics } from '../../shared/lib/analytics-types'
import { parseStoredDate } from '@nuxflow/canvas/events'

/**
 * Visitor analytics (Admin → Analytics), on Cloudflare Analytics Engine.
 *
 * One data point per view in the `AE` dataset, indexed by site id:
 *   blobs: [
 *     'view',       // blob1: event discriminator
 *     path,         // blob2: normalized public path
 *     country,      // blob3: 2-letter CF country code
 *     referrerHost, // blob4: external referrer host ('' for direct/internal)
 *     device,       // blob5: desktop | mobile | tablet
 *     browser,      // blob6: Chrome | Safari | Firefox | Edge | Opera | Other
 *     entry,        // blob7: '1' on the first view of a visit, '' otherwise
 *     utmSource,    // blob8: utm_source (optional)
 *     utmMedium,    // blob9: utm_medium (optional)
 *     utmCampaign,  // blob10: utm_campaign (optional)
 *   ]
 *   doubles: [1]
 */

export const ANALYTICS_TOKEN_KEY = 'analytics.cf_api_token'
export { ANALYTICS_RANGES }
export type { AnalyticsFilters, AnalyticsRange, SiteAnalytics }

// ─── Recording ────────────────────────────────────────────────────────────────

const BOT_UA = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|monitor|uptime|phantom|puppeteer|playwright|selenium|curl|wget|python|httpclient|okhttp|go-http|node-fetch|axios|java\//i

export function isLikelyBot(userAgent: string | null | undefined): boolean {
  if (!userAgent) return true
  return detectCrawler(userAgent) !== null || BOT_UA.test(userAgent)
}

export function deviceClass(userAgent: string | null | undefined): 'mobile' | 'tablet' | 'desktop' {
  const ua = userAgent ?? ''
  if (/ipad|tablet|kindle|silk|playbook|android(?!.*mobile)/i.test(ua)) return 'tablet'
  if (/mobi|iphone|ipod|android|blackberry|opera mini|iemobile/i.test(ua)) return 'mobile'
  return 'desktop'
}

export function browserFamily(userAgent: string | null | undefined): string {
  const ua = userAgent ?? ''
  if (!ua) return 'Other'
  if (/edg(?:a|ios)?\//i.test(ua)) return 'Edge'
  if (/opr\/|opera/i.test(ua)) return 'Opera'
  if (/firefox|fxios/i.test(ua)) return 'Firefox'
  if (/chrome|crios|chromium/i.test(ua)) return 'Chrome'
  if (/safari/i.test(ua)) return 'Safari'
  return 'Other'
}

export function sanitizeUtm(raw: string | null | undefined): string {
  if (!raw) return ''
  return raw.trim().replace(/[^\w.\-+ ]+/g, '').slice(0, 64)
}

export function referrerHost(referrer: string | null | undefined, ownHost: string | null | undefined): string {
  if (!referrer) return ''
  let host: string
  try {
    const url = new URL(referrer)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    host = url.hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
  const own = (ownHost ?? '').toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '')
  return host === own ? '' : host.slice(0, 128)
}

const FILE_PATH = /\.[a-z0-9]{1,8}$/i

/** The path as it's counted, or null when it isn't a public page. */
export function normalizeViewPath(raw: string): string | null {
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return null
  let path = raw.split(/[?#]/, 1)[0]!
  if (path.length > 1) path = path.replace(/\/+$/, '')
  if (!path || path.length > 256) return null
  if (!isPageCachePath(path) || isNoindexPath(path) || FILE_PATH.test(path)) return null
  return path
}

export interface PageViewInput {
  path: string
  referrer?: string
  entry?: boolean
  utmSource?: string
  utmMedium?: string
  utmCampaign?: string
}

export function recordPageView(event: H3Event, siteId: string, view: PageViewInput): boolean {
  const ae = getAnalyticsEngine(event)
  if (!ae) return false
  const userAgent = getRequestHeader(event, 'user-agent')
  if (isLikelyBot(userAgent)) return false
  const path = normalizeViewPath(view.path)
  if (!path) return false

  try {
    ae.writeDataPoint({
      blobs: [
        'view',
        path,
        (getRequestHeader(event, 'cf-ipcountry') ?? 'XX').toUpperCase().slice(0, 2),
        referrerHost(view.referrer, getRequestHeader(event, 'host')),
        deviceClass(userAgent),
        browserFamily(userAgent),
        view.entry ? '1' : '',
        sanitizeUtm(view.utmSource),
        sanitizeUtm(view.utmMedium),
        sanitizeUtm(view.utmCampaign),
      ],
      doubles: [1],
      indexes: [siteId],
    })
    return true
  } catch (err) {
    console.error('[analytics] Analytics Engine write failed', err)
    return false
  }
}

// ─── Reading ──────────────────────────────────────────────────────────────────

export interface AnalyticsQueryConfig {
  accountId: string
  token: string
  dataset: string
}

const SAFE_ID = /^[\w-]{1,64}$/
const SAFE_DATASET = /^\w{1,64}$/

/** Escapes a filter literal for ClickHouse/AE SQL single-quoted strings. */
function sqlString(val: string): string {
  return `'${val.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

function buildFilterClauses(filters: AnalyticsFilters): string {
  const clauses: string[] = []
  if (filters.path) clauses.push(`AND blob2 = ${sqlString(filters.path.slice(0, 256))}`)
  if (filters.country) clauses.push(`AND blob3 = ${sqlString(filters.country.toUpperCase().slice(0, 2))}`)
  if (filters.referrer !== undefined) clauses.push(`AND blob4 = ${sqlString(filters.referrer.slice(0, 128))}`)
  if (filters.device) clauses.push(`AND blob5 = ${sqlString(filters.device.slice(0, 16))}`)
  if (filters.browser) clauses.push(`AND blob6 = ${sqlString(filters.browser.slice(0, 32))}`)
  if (filters.campaign) clauses.push(`AND blob10 = ${sqlString(filters.campaign.slice(0, 64))}`)
  return clauses.join(' ')
}

export function analyticsSql(dataset: string, siteId: string, days: AnalyticsRange, filters: AnalyticsFilters = {}) {
  if (!SAFE_DATASET.test(dataset)) throw new Error('Invalid Analytics Engine dataset name')
  if (!SAFE_ID.test(siteId)) throw new Error('Invalid site id')
  if (!ANALYTICS_RANGES.includes(days)) throw new Error('Invalid range')

  const filterSql = buildFilterClauses(filters)
  // Pad start by 1 day on the left so timezone folding has complete edge days.
  const start = `toStartOfInterval(NOW(), INTERVAL '1' DAY) - INTERVAL '${days}' DAY`
  const base = `FROM ${dataset} WHERE index1 = '${siteId}' AND blob1 = 'view' ${filterSql}`
  const current = `${base} AND timestamp >= ${start}`
  const top = (blob: string, limit: number, extra = '') =>
    `SELECT ${blob} AS key, SUM(_sample_interval) AS views ${current} ${extra} GROUP BY key ORDER BY views DESC LIMIT ${limit}`

  return {
    total: `SELECT SUM(_sample_interval) AS views ${current}`,
    live: `SELECT SUM(_sample_interval) AS views ${base} AND timestamp >= NOW() - INTERVAL '5' MINUTE`,
    previous: days * 2 <= 90
      ? `SELECT SUM(_sample_interval) AS views ${base} AND timestamp >= ${start} - INTERVAL '${days}' DAY AND timestamp < ${start}`
      : null,
    // Hourly buckets so we can fold cleanly into the site's IANA time zone in TypeScript.
    series: `SELECT toStartOfInterval(timestamp, INTERVAL '1' HOUR) AS day, SUM(_sample_interval) AS views ${current} GROUP BY day ORDER BY day`,
    pages: top('blob2', 15),
    entryPages: top('blob2', 10, `AND blob7 = '1'`),
    countries: top('blob3', 10),
    referrers: top('blob4', 10),
    devices: top('blob5', 3),
    browsers: top('blob6', 10, `AND blob6 != ''`),
    // Visits from AI assistants, by referrer host or utm_source (folded per assistant in TS).
    aiAssistants: `SELECT blob4 AS host, blob8 AS source, SUM(_sample_interval) AS views ${current} AND (blob4 IN (${AI_REFERRER_HOSTS.map(sqlString).join(', ')}) OR blob8 IN (${AI_UTM_SOURCES.map(sqlString).join(', ')})) GROUP BY host, source ORDER BY views DESC LIMIT 50`,
    campaigns: `SELECT blob8 AS source, blob9 AS medium, blob10 AS campaign, SUM(_sample_interval) AS views ${current} AND (blob8 != '' OR blob9 != '' OR blob10 != '') GROUP BY source, medium, campaign ORDER BY views DESC LIMIT 10`,
  }
}

export class AnalyticsQueryError extends Error {}

async function runSql(cfg: AnalyticsQueryConfig, sql: string): Promise<Record<string, unknown>[]> {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${cfg.accountId}/analytics_engine/sql`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.token}` },
    body: sql,
  })
  const text = await res.text()
  if (!res.ok) {
    if (/unknown table|does not exist|table .* not found/i.test(text)) return []
    if (res.status === 401 || res.status === 403) {
      throw new AnalyticsQueryError('Cloudflare refused the analytics API token. It needs the permission Account → Account Analytics → Read, for the account the Worker runs in.')
    }
    throw new AnalyticsQueryError(`Cloudflare's analytics API returned ${res.status}: ${text.slice(0, 300)}`)
  }
  try {
    const json = JSON.parse(text) as { data?: Record<string, unknown>[] }
    return json.data ?? []
  } catch {
    throw new AnalyticsQueryError('Cloudflare\'s analytics API sent a response NuxFlow couldn\'t read.')
  }
}

const num = (v: unknown): number => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n) : 0
}

/** Formats an instant as YYYY-MM-DD in the given IANA timezone (falling back to UTC). */
export function formatDayInTimeZone(date: Date, timeZone = 'UTC'): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
  }
  catch {
    return date.toISOString().slice(0, 10)
  }
}

/** The days the report covers, oldest first, as YYYY-MM-DD in `timeZone`. */
export function reportDays(days: AnalyticsRange, now = new Date(), timeZone = 'UTC'): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  // Walk backwards in 24h steps from now, deduplicating around DST transitions.
  for (let i = days - 1; i >= 0; i--) {
    const d = formatDayInTimeZone(new Date(now.getTime() - i * 86_400_000), timeZone)
    if (!seen.has(d)) {
      seen.add(d)
      out.push(d)
    }
  }
  return out
}

const reportCache = createIsolateCache<SiteAnalytics>(5 * 60_000, 100)
const pageMapCache = createIsolateCache<Record<string, number>>(5 * 60_000, 100)

export function clearAnalyticsCache(): void {
  reportCache.clear()
  pageMapCache.clear()
}

export async function querySiteAnalytics(
  cfg: AnalyticsQueryConfig,
  siteId: string,
  days: AnalyticsRange,
  now = new Date(),
  opts: { timeZone?: string; filters?: AnalyticsFilters } = {},
): Promise<SiteAnalytics> {
  const timeZone = opts.timeZone || 'UTC'
  const filters = opts.filters ?? {}
  const cacheKey = `${siteId}:${days}:${timeZone}:${JSON.stringify(filters)}`
  const cached = reportCache.get(cacheKey)
  if (cached) return cached

  const sql = analyticsSql(cfg.dataset, siteId, days, filters)
  const [total, live, previous, series, pages, entryPages, countries, referrers, devices, browsers, campaigns, aiAssistants] = await Promise.all([
    runSql(cfg, sql.total),
    runSql(cfg, sql.live),
    sql.previous ? runSql(cfg, sql.previous) : Promise.resolve(null),
    runSql(cfg, sql.series),
    runSql(cfg, sql.pages),
    runSql(cfg, sql.entryPages),
    runSql(cfg, sql.countries),
    runSql(cfg, sql.referrers),
    runSql(cfg, sql.devices),
    runSql(cfg, sql.browsers),
    runSql(cfg, sql.campaigns),
    runSql(cfg, sql.aiAssistants),
  ])

  const byDay = new Map<string, number>()
  for (const r of series) {
    const rawBucket = String(r.bucket ?? r.day ?? '')
    if (!rawBucket) continue
    const parsed = parseStoredDate(rawBucket)
    const dayKey = parsed ? formatDayInTimeZone(parsed, timeZone) : rawBucket.slice(0, 10)
    byDay.set(dayKey, (byDay.get(dayKey) ?? 0) + num(r.views))
  }

  const dayList = reportDays(days, now, timeZone)
  const seriesPoints = dayList.map(day => ({ day, views: byDay.get(day) ?? 0 }))
  const rows = (list: Record<string, unknown>[]) => list.map(r => ({ key: String(r.key ?? ''), views: num(r.views) })).filter(r => r.views > 0)

  const report: SiteAnalytics = {
    days,
    timeZone,
    views: seriesPoints.reduce((sum, d) => sum + d.views, 0) || num(total[0]?.views),
    liveViews: num(live[0]?.views),
    previousViews: previous ? num(previous[0]?.views) : null,
    series: seriesPoints,
    pages: rows(pages).map(r => ({ path: r.key, views: r.views })),
    entryPages: rows(entryPages).map(r => ({ path: r.key, views: r.views })),
    referrers: rows(referrers).map(r => ({ host: r.key, views: r.views })),
    aiAssistants: groupAiReferrals(aiAssistants.map(r => ({ host: String(r.host ?? ''), source: String(r.source ?? ''), views: num(r.views) }))),
    countries: rows(countries).map(r => ({ code: r.key, views: r.views })),
    devices: rows(devices).map(r => ({ device: r.key, views: r.views })),
    browsers: rows(browsers).map(r => ({ browser: r.key, views: r.views })),
    campaigns: campaigns
      .map(r => ({
        source: String(r.source ?? ''),
        medium: String(r.medium ?? ''),
        campaign: String(r.campaign ?? ''),
        views: num(r.views),
      }))
      .filter(r => r.views > 0),
    filters,
  }
  reportCache.set(cacheKey, report)
  return report
}

/** Per-path 30-day view counts for the admin content list and editor. */
export async function queryPageViewsMap(cfg: AnalyticsQueryConfig, siteId: string, days: AnalyticsRange = 30): Promise<Record<string, number>> {
  if (!SAFE_DATASET.test(cfg.dataset)) throw new Error('Invalid Analytics Engine dataset name')
  if (!SAFE_ID.test(siteId)) throw new Error('Invalid site id')

  const cacheKey = `${siteId}:${days}`
  const cached = pageMapCache.get(cacheKey)
  if (cached) return cached

  const start = `toStartOfInterval(NOW(), INTERVAL '1' DAY) - INTERVAL '${days - 1}' DAY`
  const sql = `SELECT blob2 AS path, SUM(_sample_interval) AS views FROM ${cfg.dataset} WHERE index1 = '${siteId}' AND blob1 = 'view' AND timestamp >= ${start} GROUP BY path ORDER BY views DESC LIMIT 500`
  const rows = await runSql(cfg, sql)
  const map: Record<string, number> = {}
  for (const r of rows) {
    const p = String(r.path ?? '')
    const v = num(r.views)
    if (p && v > 0) map[p] = v
  }
  pageMapCache.set(cacheKey, map)
  return map
}
