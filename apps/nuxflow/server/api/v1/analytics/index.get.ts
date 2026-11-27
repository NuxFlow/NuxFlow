import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { requireRole } from '../../../utils/permissions'
import { ANALYTICS_RANGES, type AnalyticsFilters, type AnalyticsRange } from '../../../utils/analytics'
import { loadSiteAnalytics } from '../../../utils/analytics-report'
import { requireSiteId } from '../../../utils/site-context'
import type { AnalyticsResponse } from '../../../../shared/lib/analytics-types'

const querySchema = z.object({
  days: z.coerce.number().int().refine((d): d is AnalyticsRange => (ANALYTICS_RANGES as readonly number[]).includes(d)).default(30),
  path: z.string().max(256).optional(),
  referrer: z.string().max(128).optional(),
  country: z.string().max(2).optional(),
  device: z.string().max(16).optional(),
  browser: z.string().max(32).optional(),
  campaign: z.string().max(64).optional(),
})

/** Admin → Analytics: this site's page views, from Analytics Engine (utils/analytics.ts). */
export default defineEventHandler(async (event): Promise<AnalyticsResponse> => {
  await requireRole(event, 'editor')
  const siteId = requireSiteId(event)
  const q = await parseQuery(event, querySchema)
  const filters: AnalyticsFilters = {
    ...(q.path ? { path: q.path } : {}),
    ...(q.referrer !== undefined ? { referrer: q.referrer } : {}),
    ...(q.country ? { country: q.country } : {}),
    ...(q.device ? { device: q.device } : {}),
    ...(q.browser ? { browser: q.browser } : {}),
    ...(q.campaign ? { campaign: q.campaign } : {}),
  }
  return loadSiteAnalytics(event, siteId, q.days as AnalyticsRange, filters)
})
