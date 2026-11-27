import { defineEventHandler } from 'h3'
import { requireAuth } from '../../../utils/permissions'
import { loadPageViewsMap } from '../../../utils/analytics-report'
import { requireSiteId } from '../../../utils/site-context'
import type { PageViewsMapResponse } from '../../../../shared/lib/analytics-types'

/** Per-path 30-day page views for the admin content list and editor. */
export default defineEventHandler(async (event): Promise<PageViewsMapResponse> => {
  await requireAuth(event)
  const siteId = requireSiteId(event)
  return loadPageViewsMap(event, siteId, 30)
})
