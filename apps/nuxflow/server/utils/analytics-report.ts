import { useRuntimeConfig } from 'nitropack/runtime'
import type { H3Event } from 'h3'
import { useDb } from './db'
import { getAnalyticsEngine } from './cf-env'
import { getPlatformSetting } from './control-plane'
import { getSiteInfo } from './site-info'
import {
  ANALYTICS_TOKEN_KEY,
  AnalyticsQueryError,
  queryPageViewsMap,
  querySiteAnalytics,
  type AnalyticsFilters,
  type AnalyticsRange,
} from './analytics'
import type { AnalyticsResponse, PageViewsMapResponse } from '../../shared/lib/analytics-types'

async function resolveAnalyticsConfig(event: H3Event) {
  const db = useDb(event)
  const [token, accountId] = await Promise.all([
    getPlatformSetting(db, ANALYTICS_TOKEN_KEY),
    getPlatformSetting(db, 'cloudflare.account_id'),
  ])
  const recording = getAnalyticsEngine(event) !== null
  const readable = !!token && !!accountId && /^[a-f0-9]{32}$/i.test(accountId)
  return {
    recording,
    readable,
    cfg: readable ? { accountId: accountId!, token: token!, dataset: useRuntimeConfig().analyticsDataset } : null,
  }
}

/**
 * A site's page-view report as Admin → Analytics shows it (GET /api/v1/analytics and the
 * MCP `get_analytics` tool).
 */
export async function loadSiteAnalytics(
  event: H3Event,
  siteId: string,
  days: AnalyticsRange,
  filters: AnalyticsFilters = {},
): Promise<AnalyticsResponse> {
  const { recording, readable, cfg } = await resolveAnalyticsConfig(event)
  if (!readable || !cfg) return { recording, readable, report: null, error: null }

  try {
    const site = await getSiteInfo(event, siteId)
    const report = await querySiteAnalytics(cfg, siteId, days, new Date(), {
      timeZone: site?.timezone || 'UTC',
      filters,
    })
    return { recording, readable, report, error: null }
  } catch (err) {
    if (!(err instanceof AnalyticsQueryError)) console.error('[analytics] Query failed', err)
    return { recording, readable, report: null, error: err instanceof AnalyticsQueryError ? err.message : 'Could not load analytics from Cloudflare.' }
  }
}

/** Per-path 30-day view counts for the admin content list & editor. */
export async function loadPageViewsMap(event: H3Event, siteId: string, days: AnalyticsRange = 30): Promise<PageViewsMapResponse> {
  const { readable, cfg } = await resolveAnalyticsConfig(event)
  if (!readable || !cfg) return { readable: false, days, viewsByPath: {} }
  try {
    const viewsByPath = await queryPageViewsMap(cfg, siteId, days)
    return { readable: true, days, viewsByPath }
  }
  catch {
    return { readable: true, days, viewsByPath: {} }
  }
}
