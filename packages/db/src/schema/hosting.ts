import { sqliteTable, text, integer, real, index, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { sites } from './sites'
import { sql } from 'drizzle-orm'

/**
 * Hosting & platform schema boundary:
 * Although NuxFlow runs on a single D1 database per instance (with member pools for
 * physical isolation at scale), keep platform/hosting tables logically decoupled from
 * CMS tenant tables:
 * 1. Place new hosting/platform tables in this file rather than CMS schema files (`sites.ts`, `content.ts`, etc.).
 * 2. Store references to CMS tables (`sites`, `users`) as plain `text` columns with no DB-level
 *    `.references()` FKs (and avoid naming non-tenant-scoped columns `site_id`), so tenant
 *    deletes or table-rebuild migrations cannot cascade into billing/platform records.
 *    (`site_domains` is the existing exception because it is per-site routing metadata that
 *    legitimately cascades with `sites`.)
 * 3. Exclude platform/hosting tables from per-site backups (`apps/nuxflow/server/utils/backup.ts`).
 */

// Hosting plans — what the platform operator sells to a site owner ("Starter: 1 GB
// storage, 20,000 views a month"). Not to be confused with `membership_tiers`
// (payments.ts), which a site sells to its own visitors. A site points at a plan through
// the plain `sites.hosting_plan_id` column (no DB-level FK: see the comment on `sites`);
// a null plan id is the built-in, unlimited plan. Every `max_*` column is a limit, and
// null means unlimited. Enforcement lives in apps/nuxflow/server/utils/hosting-plans.ts.
export const hostingPlans = sqliteTable('hosting_plans', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  /** Shown only — payment is handled elsewhere. */
  priceText: text('price_text').notNull().default(''),
  sortOrder: integer('sort_order').notNull().default(0),
  // Hard limits: the action that would go over is refused.
  maxStorageBytes: integer('max_storage_bytes'),
  maxContentItems: integer('max_content_items'),
  maxTeamMembers: integer('max_team_members'),
  maxSiteMembers: integer('max_site_members'),
  maxPlugins: integer('max_plugins'),
  maxAiCallsPerMonth: integer('max_ai_calls_per_month'),
  maxEmailsPerMonth: integer('max_emails_per_month'),
  maxInboundEmailsPerMonth: integer('max_inbound_emails_per_month'),
  maxVisitorAiCreditsPerMonth: integer('max_visitor_ai_credits_per_month'),
  // Hard monthly limit: AI credits the website chatbot uses (its own bucket, so a busy
  // chatbot can't pause spam checks and the other visitor AI).
  maxChatCreditsPerMonth: integer('max_chat_credits_per_month'),
  // Soft limits: counted only; the operator is notified at 80% and 100%.
  maxViewsPerMonth: integer('max_views_per_month'),
  maxRendersPerMonth: integer('max_renders_per_month'),
  maxPluginCallsPerMonth: integer('max_plugin_calls_per_month'),
  maxDatabaseBytes: integer('max_database_bytes'),
  // Hard limit: customers' own domains on a site (0 = not included in this plan).
  maxCustomDomains: integer('max_custom_domains'),
  // Hard limit: products in the site's shop.
  maxProducts: integer('max_products'),
  // Hard limit: minutes of video kept in the operator's Cloudflare Stream account (0 = not
  // included). Defaults to 0 so plans made before video existed don't hand it out unlimited.
  maxVideoMinutes: integer('max_video_minutes').default(0),
  // Hard monthly limit: minutes of the operator's Stream video watched (0 = none). Counted
  // hourly from Stream's analytics; at the limit the site's Stream videos pause until the 1st.
  maxVideoMinutesWatchedPerMonth: integer('max_video_minutes_watched_per_month').default(0),
  // Infrastructure / Cloudflare add-ons (shared/lib/hosting-plan-limits.ts, PLAN_FEATURES). Off by default.
  allowImageTransformations: integer('allow_image_transformations', { mode: 'boolean' }).notNull().default(false),
  /** Customers may ask for their site to be stored in the EU (apps/nuxflow/server/utils/eu-storage.ts). */
  allowEuStorage: integer('allow_eu_storage', { mode: 'boolean' }).notNull().default(false),
  // CMS module entitlements (shared/lib/site-features.ts, SITE_FEATURE_KEYS). Null = all modules allowed.
  allowedFeatures: text('allowed_features', { mode: 'json' }).$type<Record<string, boolean> | null>(),
  // Selling the plan (the hosting-platform sign-up, apps/nuxflow/server/utils/hosting-billing.ts).
  // Prices are in major units (5 = £5); null = not offered at that interval. NuxFlow
  // creates the Stripe product/prices from these and keeps their ids here — a changed
  // amount gets a new Stripe price (prices are immutable), existing subscribers stay on
  // the old one until the operator moves them.
  /** Shown on the sign-up page. A plan that isn't public can still be given out by hand. */
  isPublic: integer('is_public', { mode: 'boolean' }).notNull().default(false),
  priceMonthly: real('price_monthly'),
  priceYearly: real('price_yearly'),
  currency: text('currency').notNull().default('gbp'),
  /** Free days before the first charge (card taken at sign-up). 0 = none. */
  trialDays: integer('trial_days').notNull().default(0),
  stripeProductId: text('stripe_product_id'),
  stripePriceMonthlyId: text('stripe_price_monthly_id'),
  stripePriceYearlyId: text('stripe_price_yearly_id'),
  /**
   * The member pool a sign-up on this plan gets its site in (apps/nuxflow/server/utils/
   * pool-sites.ts); null = the control plane itself. A pool id, not a FK: pools aren't rows.
   */
  defaultPoolId: text('default_pool_id'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
})

// One row per customer sign-up on a hosting platform: the Stripe subscription that pays
// for one customer site. Platform data, not tenant data — `hostedSiteId` is the site it
// pays for, deliberately not named `site_id` (the integration tests' tenant query guard
// treats a `site_id` column as "must be filtered by the request's site", which this table
// never is) and a plain column with no FK, like `sites.hosting_plan_id`: deleting a site
// must not silently delete the record that it was being paid for (the deletion path
// cancels the subscription instead). Same for `ownerUserId` and `planId`.
export const hostingSubscriptions = sqliteTable('hosting_subscriptions', {
  id: text('id').primaryKey(),
  ownerUserId: text('owner_user_id').notNull(),
  planId: text('plan_id').notNull(),
  interval: text('interval', { enum: ['month', 'year'] }).notNull(),
  /** `checkout` until Stripe confirms payment; then Stripe's own subscription status. */
  status: text('status').notNull().default('checkout'),
  /** What the customer asked for at sign-up; the site is created from these. */
  requestedSubdomain: text('requested_subdomain').notNull(),
  requestedSiteName: text('requested_site_name').notNull(),
  template: text('template').notNull().default('landing'),
  hostedSiteId: text('hosted_site_id'),
  /** 'eu' when the customer asked for EU storage, at sign-up or later. What they asked for, not where the site is now. */
  dataLocation: text('data_location', { enum: ['eu'] }),
  stripeCustomerId: text('stripe_customer_id'),
  stripeSubscriptionId: text('stripe_subscription_id').unique(),
  stripeCheckoutSessionId: text('stripe_checkout_session_id').unique(),
  stripePriceId: text('stripe_price_id'),
  unitAmountMinor: integer('unit_amount_minor'),
  currency: text('currency'),
  discountPercent: real('discount_percent'),
  discountAmountMinor: integer('discount_amount_minor'),
  discountCode: text('discount_code'),
  discountEndsAt: text('discount_ends_at'),
  currentPeriodEnd: text('current_period_end'),
  cancelAtPeriodEnd: integer('cancel_at_period_end', { mode: 'boolean' }).notNull().default(false),
  /** When Stripe first reported the payment failing (cleared once it's paid). */
  pastDueSince: text('past_due_since'),
  /** True while NuxFlow has put the site into maintenance for non-payment, so it knows to reopen it once paid. */
  pausedForNonPayment: integer('paused_for_non_payment', { mode: 'boolean' }).notNull().default(false),
  endedAt: text('ended_at'),
  deletionWarnedStage: integer('deletion_warned_stage').notNull().default(0),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, t => [
  index('idx_hosting_subscriptions_owner').on(t.ownerUserId),
  index('idx_hosting_subscriptions_site').on(t.hostedSiteId),
  index('idx_hosting_subscriptions_subdomain').on(t.requestedSubdomain),
])

// Extra addresses a site answers on, besides its main one (`sites.domain`). A request on
// any of them redirects to the main address (02.multi-site.ts). Two kinds:
//   - `custom`: a customer's own domain, registered with Cloudflare for SaaS
//     (apps/nuxflow/server/utils/hosting-domains.ts); `cf_custom_hostname_id` is its id
//     there, and the row stays even while it is the main address, so it can be removed
//     from Cloudflare later.
//   - `platform`: the site's original <name>.<sites domain> address after a custom domain
//     was made the main one — no Cloudflare object, it's covered by the wildcard route.
// A brand-new table, so the cascade from `sites` needs no rebuild of anything existing.
export const siteDomains = sqliteTable('site_domains', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  hostname: text('hostname').notNull(),
  kind: text('kind', { enum: ['custom', 'platform'] }).notNull(),
  cfCustomHostnameId: text('cf_custom_hostname_id'),
  /** Cloudflare's hostname status (pending, active, moved, …); 'active' for platform rows. */
  status: text('status').notNull().default('pending'),
  /** Cloudflare's certificate status (pending_validation, active, …). */
  sslStatus: text('ssl_status'),
  /** The latest problems Cloudflare reported, as a JSON array of strings. */
  verificationErrors: text('verification_errors', { mode: 'json' }).$type<string[]>(),
  verificationType: text('verification_type'),
  verificationName: text('verification_name'),
  verificationValue: text('verification_value'),
  lastCheckedAt: text('last_checked_at'),
  /** Set once the owner has been told the domain works, so they're told only once. */
  liveNotifiedAt: text('live_notified_at'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, t => [
  uniqueIndex('idx_site_domains_hostname').on(t.hostname),
  index('idx_site_domains_site').on(t.siteId),
  index('idx_site_domains_pending_custom').on(t.lastCheckedAt).where(sql`${t.kind} = 'custom' AND ${t.cfCustomHostnameId} IS NOT NULL AND ${t.liveNotifiedAt} IS NULL`),
])
