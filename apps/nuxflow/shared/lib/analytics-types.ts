// Admin → Analytics: what GET /api/v1/analytics sends (server/utils/analytics.ts builds the
// report). Import-free.

export const ANALYTICS_RANGES = [7, 30, 90] as const
export type AnalyticsRange = typeof ANALYTICS_RANGES[number]

export interface AnalyticsFilters {
  path?: string
  referrer?: string
  country?: string
  device?: string
  browser?: string
  campaign?: string
}

export interface UtmCampaignRow {
  source: string
  medium: string
  campaign: string
  views: number
}

export interface SiteAnalytics {
  days: AnalyticsRange
  timeZone: string
  views: number
  /** Views recorded in the last 5 minutes. */
  liveViews: number
  /** Views in the period before this one; null when that's past Cloudflare's 3-month retention. */
  previousViews: number | null
  series: { day: string; views: number }[]
  pages: { path: string; views: number }[]
  entryPages: { path: string; views: number }[]
  referrers: { host: string; views: number }[]
  /** Visits from AI assistants (ChatGPT, Perplexity…), by referrer or utm_source. */
  aiAssistants: { name: string; views: number }[]
  countries: { code: string; views: number }[]
  devices: { device: string; views: number }[]
  browsers: { browser: string; views: number }[]
  campaigns: UtmCampaignRow[]
  filters: AnalyticsFilters
}

export interface AnalyticsResponse {
  /** The `AE` binding is in wrangler.toml, so views are being recorded. */
  recording: boolean
  /** The operator has saved an API token and account ID, so they can be read back. */
  readable: boolean
  report: SiteAnalytics | null
  error: string | null
}

export interface PageViewsMapResponse {
  readable: boolean
  days: number
  viewsByPath: Record<string, number>
}
