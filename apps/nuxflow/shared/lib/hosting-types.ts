// What a hosting customer sees on the accounts origin (My hosting, signing up for a site,
// their own domains): /api/accounts/hosting/** (server/utils/hosting-billing.ts,
// hosting-domains.ts). Import-free.

import type { DataJurisdiction } from './data-location'
import type { SiteFeatureKey, SiteFeatures } from './site-features'

/** A plan on sale (listPublicPlans()). A price is null when it can't be bought that way. */
export interface PublicHostingPlan {
  id: string
  name: string
  description: string
  /** The operator's own wording for the price, shown instead when set. */
  priceText: string
  currency: string
  priceMonthly: number | null
  priceYearly: number | null
  trialDays: number
  /** Null = unlimited. */
  limits: {
    maxStorageBytes: number | null
    maxContentItems: number | null
    maxTeamMembers: number | null
    maxSiteMembers: number | null
    maxAiCallsPerMonth: number | null
    maxVisitorAiCreditsPerMonth: number | null
    maxChatCreditsPerMonth: number | null
    maxEmailsPerMonth: number | null
    maxInboundEmailsPerMonth: number | null
    maxPlugins: number | null
    maxProducts: number | null
    maxCustomDomains: number | null
    maxVideoMinutes: number | null
    maxVideoMinutesWatchedPerMonth: number | null
  }
  features: {
    imageTransformations: boolean
    /** The customer may choose to have their data stored in the EU. */
    euStorage: boolean
    chatbot: boolean
    shop: boolean
    modules: SiteFeatureKey[]
    allowedFeatures: SiteFeatures | null
  }
}

/** GET /api/accounts/hosting: is hosting sign-up offered here, and what's for sale. */
export interface HostingSignupInfo {
  enabled: boolean
  /** False while the operator has paused new sign-ups (no plans are listed then). */
  signupsOpen: boolean
  /** Where customer sites get their address, e.g. `nuxflow.site`. */
  sitesDomain: string | null
  plans: PublicHostingPlan[]
  /** The operator's terms of service; when set, sign-up asks people to agree to them. */
  termsUrl: string | null
  /** False while Platform → "Customers' own domains" isn't set up, so plans don't promise them. */
  customDomains?: boolean
  /** Somewhere in the EU has room for a new site right now. */
  euStorageAvailable?: boolean
  /** The visitor seems to be in the UK or Europe, so sign-up starts on EU storage. */
  suggestEuStorage?: boolean
}

/** GET /api/accounts/hosting/subdomain: is this address free? */
export interface SubdomainCheck {
  available: boolean
  domain: string
  /** Why not, in words for the customer. */
  reason?: string
}

/** One sign-up on My hosting (listCustomerHosting()), newest first. */
export interface CustomerHostedSite {
  id: string
  /** Stripe's subscription status, or `checkout` before payment. */
  status: string
  interval: 'month' | 'year'
  plan: { id: string; name: string } | null
  /** Null until the site has been created. */
  site: { id: string; name: string; domain: string; status: string } | null
  requestedSiteName: string
  /** Where the site's data is stored: 'eu', null for no fixed region, left out when not known. */
  storedIn?: DataJurisdiction | null
  /** They've asked for EU storage (at sign-up or here). */
  euRequested: boolean
  /** Their plan lets them ask for it. */
  euAllowed: boolean
  currentPeriodEnd: string | null
  cancelAtPeriodEnd: boolean
  pastDueSince: string | null
  /** Put into maintenance for non-payment (reopens by itself once paid). */
  paused: boolean
  billedAmountMinor?: number | null
  billedCurrency?: string | null
  discountPercent?: number | null
  discountAmountMinor?: number | null
  discountCode?: string | null
  discountEndsAt?: string | null
  scheduledDeletionAt?: string | null
}

export interface CustomerHostingResponse {
  subscriptions: CustomerHostedSite[]
}

/** One of a site's addresses: the main one first, then the others. */
export interface CustomerDomain {
  hostname: string
  /** `custom` = the customer's own domain; `platform` = the address the site started with. */
  kind: 'custom' | 'platform'
  main: boolean
  live: boolean
  status: string
  sslStatus: string | null
  errors: string[]
  verification?: { type: string; name: string; value: string } | null
}

/** The domains panel (domainPanel(), every /api/accounts/hosting/domains route). */
export interface CustomerDomainPanel {
  /** Own domains are set up on this platform. */
  available: boolean
  /** Where the customer points their CNAME. */
  target: string
  /** How many own domains the plan allows (null = no limit). */
  allowed: number | null
  used: number
  domains: CustomerDomain[]
}
