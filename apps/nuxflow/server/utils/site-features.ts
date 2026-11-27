import type { H3Event } from 'h3'
import { parseSiteFeatures, SITE_FEATURES_KEY, type SiteFeatures } from '../../shared/lib/site-features'
import { resolveSetting } from './settings'

/** Reads the site's visible admin feature modules (`admin.features` setting). */
export async function getSiteFeatures(event: H3Event): Promise<SiteFeatures> {
  const raw = await resolveSetting(event, SITE_FEATURES_KEY)
  return parseSiteFeatures(raw)
}
