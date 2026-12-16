// Super Admin → Sites: what GET /api/v1/admin/sites sends (server/api/v1/admin/sites/
// index.get.ts, built by listAllSites() in server/utils/pool-sites.ts). Import-free.

export interface SiteOwnerSummary {
  userId: string
  name: string
  email: string
}

export interface SiteBillingSummary {
  subscriptionId: string
  status: string
  interval: 'month' | 'year'
  currentPeriodEnd: string | null
  cancelAtPeriodEnd: boolean
  pastDueSince: string | null
  pausedForNonPayment: boolean
  /** The customer asked for EU storage, whether or not the site is there yet. */
  wantsEu: boolean
}

/** A site in the list: this Worker's own, or a member pool's. */
export interface SiteListing {
  id: string
  name: string
  domain: string
  status: string
  locale?: string
  timezone?: string
  hostingPlanId: string | null
  createdAt: string
  /** The member pool it lives in, or null for this control plane's own sites. */
  poolId: string | null
  /** The operator's own site. Always one of the control plane's; it can't be deleted while others exist. */
  isPrimary: boolean
  /** False until the site's one-time /setup wizard has been completed. Pool sites are always true. */
  setupCompleted: boolean
  /** Private operator notes (never exposed to site admins or backups). */
  operatorNotes?: string | null
  /** Locked while being moved to another pool (site-move-job.ts). */
  moving?: boolean
  /** The paying customer (for hosted sites) or the site's earliest admin. */
  owner?: SiteOwnerSummary | null
  /** Latest hosting subscription for this site, when it was provisioned through hosting billing. */
  billing?: SiteBillingSummary | null
}

export interface AdminSitesResponse {
  sites: SiteListing[]
  /** Pool bindings that didn't answer, so their sites are missing from `sites`. */
  unreachablePools: string[]
  /** The pools a new site can be created in. */
  pools: string[]
}
