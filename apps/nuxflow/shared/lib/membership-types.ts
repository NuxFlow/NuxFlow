// Membership tier shapes the server sends and the app reads. Import-free, so the paywall,
// the account page, the Memberships block and the admin all use one definition.

/** How often a tier is paid for. `one_time` is a single payment (stored as `free_once_…`). */
export type TierInterval = 'month' | 'year' | 'one_time'

/**
 * A tier as the paywall and the account page get it: from `checkContentAccess()`
 * (server/utils/content-access.ts) and GET /api/v1/account/subscription.
 */
export interface TierSummary {
  id: string
  name: string
  price: number
  currency: string
  interval: TierInterval
  features: string[]
}

/** A tier as GET /api/public/memberships lists it (the Memberships block). */
export interface PublicTier extends TierSummary {
  description: string | null
  isActive?: boolean
  allowPromotionCodes?: boolean
  trialPeriodDays?: number | null
}

/** A tier as Admin → Memberships edits it (GET /api/v1/memberships). */
export interface AdminTier extends PublicTier {
  isActive: boolean
  stripeProductId?: string | null
  stripePriceId?: string | null
  lsProductId?: string | null
  lsVariantId?: string | null
  paddleProductId?: string | null
  createdAt: string
}

const INTERVAL_LABELS: Record<TierInterval, string> = { month: 'mo', year: 'yr', one_time: 'once' }

/** The short label after a price: "£5 / mo", "£50 / yr", "£20 / once". */
export function tierIntervalLabel(interval: string): string {
  return INTERVAL_LABELS[interval as TierInterval] ?? interval
}

function monthlyEquivalent(t: { price: number; interval: string }): number {
  return t.interval === 'year' ? t.price / 12 : t.price
}

/**
 * Whether holding `held` satisfies a page gated to `required`. Exact tier match always
 * succeeds; recurring tiers form a strict price ladder (a dearer recurring tier in the
 * same currency unlocks cheaper recurring tiers, while equal-price distinct tiers do not
 * unlock each other); one-time tiers are standalone products and never unlock other tiers.
 */
export function tierCovers(
  held: Pick<TierSummary, 'id' | 'price' | 'interval' | 'currency'>,
  required: Pick<TierSummary, 'id' | 'price' | 'interval' | 'currency'>,
): boolean {
  if (held.id === required.id) return true
  if (held.interval === 'one_time' || required.interval === 'one_time') return false
  if (held.currency !== required.currency) return false
  return monthlyEquivalent(held) > monthlyEquivalent(required)
}

/** A class pass on sale, as GET /api/public/class-passes lists it (/booking/passes). */
export interface PublicClassPass {
  id: string
  name: string
  description: string | null
  credits: number
  price: number
  currency: string
  /** Days from purchase; null = never expires. */
  validDays: number | null
  /** Only sold to an address that has never bought anything from the site. */
  introOnly: boolean
  /** The kinds of class it can be spent on (term names). Empty: any class. */
  onlyFor: string[]
}

/** A class pass as Admin → Class passes edits it (GET /api/v1/class-passes). */
export interface AdminClassPass extends PublicClassPass {
  isActive: boolean
  /** Term ids it can be spent on. Null: any class. */
  allowedTermIds: string[] | null
}

/** A visitor's own membership on a site's /account page (GET /api/v1/account/subscription). */
export interface MemberSubscription {
  id: string
  status: 'active' | 'trialing' | 'past_due' | 'cancelled' | 'unpaid'
  provider: 'stripe' | 'lemonsqueezy' | 'paddle'
  currentPeriodEnd: string | null
  cancelledAt: string | null
  /** Cancelled, but keeps access until the paid period ends. */
  cancelAtPeriodEnd: boolean
  /** A free tier: no provider or billing period behind it, so cancelling ends it at once. */
  isFree: boolean
  /** Bought once (a one-time tier): nothing renews, nothing to cancel. */
  oneTime: boolean
}

export interface AccountMembership {
  subscription: MemberSubscription | null
  tier: TierSummary | null
}
