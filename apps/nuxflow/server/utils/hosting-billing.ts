import { useRuntimeConfig } from 'nitropack/runtime'
import type { H3Event } from 'h3'
import type Stripe from 'stripe'
import { and, eq, gt, inArray, isNotNull, isNull, ne, notInArray, or, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { auditLogs, contentTypes, hostingPlans, hostingSubscriptions, siteSettings, sites, userSiteRoles, users } from '@nuxflow/db/schema'
import { useDb, type Db } from './db'
import { hostingBillingOptions, hostingEndedRetentionDays, isHostingPlatform } from './hosting-platform'
import { computeScheduledDeletionAt } from './hosting-customers'
import { ENDED_SUBSCRIPTION_STATUSES } from './hosting-hold'
import { getPlanAllowedFeatures, refreshSitesAfterPlanChange, type HostingPlan } from './hosting-plans'
import { SITE_FEATURE_KEYS } from '../../shared/lib/site-features'
import { accountsUrl, isAccountsHost, isCentralAuth } from './accounts-origin'
import { eventForSite, getPrimarySite, type SiteInfo } from './site-info'
import { resolveStripeProvider, getStripeProvider } from './payments/resolve'
import { syncPaymentProvider } from './payments/sync'
import type { StripeProvider } from './payments/stripe'
import { seedNewSite, type SiteTemplate } from './site-seeding'
import { notifySiteRole } from './notify'
import { sendTemplatedEmail } from './email-template'
import { clearSiteCache } from './site-resolution'
import { domainTaken } from './site-admin'
import { changeSite, findSite, placeSiteInPool } from './pool-sites'
import { dataLocations, pickAvailablePool, poolAdminStub } from './pools'
import { cachedDataLocations, pickEuPlace } from './eu-storage'
import { httpError } from './response'
import { locationOf, type DataJurisdiction } from '../../shared/lib/data-location'
import type { CustomerHostedSite, PublicHostingPlan, SubdomainCheck } from '../../shared/lib/hosting-types'

/**
 * The hosting platform's shop: a customer picks a plan and a subdomain on the accounts
 * origin, pays through Stripe Checkout, and Stripe's webhook creates their site. Billing
 * runs in the operator's Stripe account (the primary site's `payments.stripe_secret_key`);
 * changing plan, card or cancelling happen in Stripe's Customer Portal, and NuxFlow only
 * reacts to what the webhook says.
 *
 * Failed payments ("grace, then pause"): while Stripe retries a card (`past_due`) the site
 * stays up and the operator and customer are told once. When Stripe gives up (`paused`,
 * the recommended setting with flexible billing: paying the open invoice resumes it; or
 * `unpaid`) or the subscription ends (`canceled`), the site is put into maintenance mode — visitors see
 * a "back soon" page, the customer can still sign in, export a backup and pay — and the
 * operator decides what happens next. Nothing is ever deleted automatically. A paused
 * site reopens by itself once the subscription is active again.
 */

export const HOSTING_WEBHOOK_SECRET_KEY = 'hosting.stripe_webhook_secret'

/** Stripe statuses where the site should be open. */
const LIVE_STATUSES = new Set(['active', 'trialing'])
/** Stripe statuses where NuxFlow pauses the site. */
const ENDED_STATUSES = new Set(ENDED_SUBSCRIPTION_STATUSES)
/** A sign-up that hasn't paid yet holds its subdomain this long. */
const RESERVATION_MS = 24 * 60 * 60 * 1000

export type HostingSubscription = typeof hostingSubscriptions.$inferSelect

export interface HostingContext {
  db: Db
  primary: SiteInfo
  /** The request re-pointed at the primary site, whose settings hold the operator's Stripe keys and email setup. */
  primaryEvent: H3Event
}

/** The domain customer sites live under (`NUXT_HOSTING_SITES_DOMAIN`, e.g. nuxflow.site); '' when unset. */
export function hostingSitesDomain(): string {
  return String(useRuntimeConfig().hostingSitesDomain ?? '').trim().toLowerCase().replace(/^\.+|\.+$/g, '')
}

async function platformContext(event: H3Event): Promise<HostingContext> {
  const db = useDb(event)
  if (!(await isHostingPlatform(db))) throw notFound()
  const primary = await getPrimarySite(event)
  if (!primary) throw notFound()
  return { db, primary, primaryEvent: eventForSite(event, primary.id) }
}

/**
 * For the customer-facing hosting routes: they only exist on the accounts origin of a
 * deployment running as a hosting platform. Everywhere else they're a plain 404.
 */
export async function hostingContext(event: H3Event): Promise<HostingContext> {
  if (!isCentralAuth() || !isAccountsHost(event)) throw notFound()
  return platformContext(event)
}

// ── Subdomains ───────────────────────────────────────────────────────────────

// Names a customer can't take: infrastructure, the platform's own words, and anything
// that could be mistaken for the operator.
export const RESERVED_SUBDOMAINS: ReadonlySet<string> = new Set([
  'www', 'accounts', 'account', 'admin', 'administrator', 'api', 'app', 'apps', 'mail', 'email', 'smtp', 'imap', 'pop',
  'mx', 'ns', 'ns1', 'ns2', 'dns', 'ftp', 'cdn', 'static', 'assets', 'media', 'img', 'images', 'files',
  'help', 'support', 'status', 'docs', 'blog', 'news', 'billing', 'pay', 'payments', 'checkout', 'login', 'signin',
  'signup', 'register', 'auth', 'sso', 'oauth', 'secure', 'security', 'abuse', 'postmaster', 'hostmaster',
  'webmaster', 'root', 'system', 'test', 'demo', 'dev', 'staging', 'preview', 'nuxflow', 'cloud', 'site', 'sites',
  'cf-bounce', 'autoconfig', 'autodiscover', 'customers', 'in',
])

export function normalizeSubdomain(value: string): string {
  return value.trim().toLowerCase()
}

/** Why a subdomain can't be used at all, or null when its shape is fine. */
export function subdomainProblem(name: string): string | null {
  if (!/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(name)) {
    return 'Use 3 to 32 letters, numbers and hyphens, starting and ending with a letter or number.'
  }
  // `xn--` is how look-alike international names are written; `--` elsewhere is just confusing.
  if (name.includes('--')) return "Hyphens can't be next to each other."
  if (RESERVED_SUBDOMAINS.has(name)) return 'That name is reserved. Please choose another.'
  return null
}

/** Is `name` free? An unpaid sign-up by someone else holds a name for a day. */
export async function checkSubdomain(db: Db, rawName: string, forUserId?: string): Promise<SubdomainCheck> {
  const name = normalizeSubdomain(rawName)
  const base = hostingSitesDomain()
  const domain = `${name}.${base}`
  const problem = subdomainProblem(name)
  if (problem) return { available: false, domain, reason: problem }
  const [targetRow] = await db.select({ value: siteSettings.value })
    .from(siteSettings)
    .innerJoin(sites, eq(sites.id, siteSettings.siteId))
    .where(and(eq(sites.isPrimary, true), eq(siteSettings.key, 'hosting.custom_domain_target')))
    .limit(1)
  const targetHost = typeof targetRow?.value === 'string' ? targetRow.value.trim().toLowerCase() : ''
  if (targetHost && domain === targetHost) return { available: false, domain, reason: 'That name is reserved. Please choose another.' }
  // Any site's address — here or in a member pool (site-admin.ts).
  if (await domainTaken(db, domain)) return { available: false, domain, reason: 'That address is already taken.' }
  const since = new Date(Date.now() - RESERVATION_MS).toISOString().replace('T', ' ').slice(0, 19)
  const held = await db.select({ ownerUserId: hostingSubscriptions.ownerUserId })
    .from(hostingSubscriptions)
    .where(and(
      eq(hostingSubscriptions.requestedSubdomain, name),
      isNull(hostingSubscriptions.hostedSiteId),
      inArray(hostingSubscriptions.status, ['checkout', 'incomplete', 'active', 'trialing']),
      gt(hostingSubscriptions.createdAt, since),
    ))
  if (held.some(h => h.ownerUserId !== forUserId)) return { available: false, domain, reason: 'That address is already taken.' }
  return { available: true, domain }
}

// ── Plans in Stripe ──────────────────────────────────────────────────────────

export type PlanPriceFields = Pick<HostingPlan, 'name' | 'description' | 'priceMonthly' | 'priceYearly' | 'currency' | 'stripeProductId' | 'stripePriceMonthlyId' | 'stripePriceYearlyId'>

/**
 * Brings a plan's Stripe product and prices in line with its name and prices, returning
 * the Stripe ids to store. Stripe prices can't be edited, so a changed amount or currency
 * creates a new price and archives the old one: existing subscribers keep paying the old
 * amount until moved (in Stripe), new sign-ups get the new one.
 */
export async function syncPlanToStripe(event: H3Event, before: PlanPriceFields | null, after: PlanPriceFields): Promise<Pick<HostingPlan, 'stripeProductId' | 'stripePriceMonthlyId' | 'stripePriceYearlyId'>> {
  const ids = {
    stripeProductId: after.stripeProductId,
    stripePriceMonthlyId: after.stripePriceMonthlyId,
    stripePriceYearlyId: after.stripePriceYearlyId,
  }
  const priced = after.priceMonthly != null || after.priceYearly != null
  if (!priced && !ids.stripeProductId) return ids

  const primary = await getPrimarySite(event)
  const stripe = primary ? await resolveStripeProvider(eventForSite(event, primary.id)) : null
  if (!stripe) {
    if (!priced) return ids
    throw conflict('Add your Stripe secret key on the main site (Settings → Payments) before giving a plan a price.')
  }

  if (!ids.stripeProductId) {
    if (!priced) return ids
    const product = await syncPaymentProvider('Stripe', 'create product', () => stripe.createProduct(after.name, after.description || undefined))
    ids.stripeProductId = product.id
  }
  else if (before && (before.name !== after.name || before.description !== after.description)) {
    const productId = ids.stripeProductId
    await syncPaymentProvider('Stripe', 'update product', () => stripe.updateProduct(productId, after.name, after.description || undefined))
  }

  const productId = ids.stripeProductId
  for (const [interval, amountKey, idKey] of [['month', 'priceMonthly', 'stripePriceMonthlyId'], ['year', 'priceYearly', 'stripePriceYearlyId']] as const) {
    const amount = after[amountKey]
    const oldId = ids[idKey]
    const changed = !oldId || before?.[amountKey] !== amount || before?.currency !== after.currency
    if (amount == null) {
      if (oldId) await archiveQuietly(stripe, oldId)
      ids[idKey] = null
    }
    else if (changed) {
      const price = await syncPaymentProvider('Stripe', `create ${interval}ly price`, () => stripe.createPrice(productId, amount, after.currency, interval))
      if (oldId) await archiveQuietly(stripe, oldId)
      ids[idKey] = price.id
    }
  }
  return ids
}

async function archiveQuietly(stripe: StripeProvider, priceId: string) {
  try {
    await stripe.archivePrice(priceId)
  }
  catch (err) {
    // An old price left active only means it still appears in the Stripe dashboard.
    console.warn('[hosting] Could not archive Stripe price', priceId, err)
  }
}

/** Plans offered on the sign-up page: public, with at least one price that exists in Stripe. */
export async function listPublicPlans(db: Db): Promise<PublicHostingPlan[]> {
  const plans = await db.select().from(hostingPlans).where(eq(hostingPlans.isPublic, true)).orderBy(hostingPlans.sortOrder, hostingPlans.name)
  return plans
    .filter(p => (p.priceMonthly != null && p.stripePriceMonthlyId) || (p.priceYearly != null && p.stripePriceYearlyId))
    .map(p => ({
      id: p.id,
      name: p.name,
      description: p.description,
      priceText: p.priceText,
      currency: p.currency,
      priceMonthly: p.stripePriceMonthlyId ? p.priceMonthly : null,
      priceYearly: p.stripePriceYearlyId ? p.priceYearly : null,
      trialDays: p.trialDays,
      limits: {
        maxStorageBytes: p.maxStorageBytes,
        maxContentItems: p.maxContentItems,
        maxTeamMembers: p.maxTeamMembers,
        maxSiteMembers: p.maxSiteMembers,
        maxAiCallsPerMonth: p.maxAiCallsPerMonth,
        maxVisitorAiCreditsPerMonth: p.maxVisitorAiCreditsPerMonth,
        maxChatCreditsPerMonth: p.maxChatCreditsPerMonth,
        maxEmailsPerMonth: p.maxEmailsPerMonth,
        maxInboundEmailsPerMonth: p.maxInboundEmailsPerMonth,
        maxPlugins: p.maxPlugins,
        maxProducts: p.maxProducts,
        maxCustomDomains: p.maxCustomDomains,
        maxVideoMinutes: p.maxVideoMinutes,
        maxVideoMinutesWatchedPerMonth: p.maxVideoMinutesWatchedPerMonth,
      },
      features: (() => {
        const allowed = getPlanAllowedFeatures(p)
        const modules = allowed
          ? SITE_FEATURE_KEYS.filter(k => allowed[k])
          : [...SITE_FEATURE_KEYS]
        return {
          imageTransformations: p.allowImageTransformations === true,
          euStorage: p.allowEuStorage === true,
          chatbot: allowed ? allowed.chatbot : true,
          shop: allowed ? allowed.shop : true,
          modules,
          allowedFeatures: allowed,
        }
      })(),
    }))
}

// ── Checkout ─────────────────────────────────────────────────────────────────

export interface HostingCheckoutRequest {
  user: { id: string; email: string; name: string }
  planId: string
  interval: 'month' | 'year'
  subdomain: string
  siteName: string
  template: SiteTemplate
  /** The terms the customer agreed to, kept on the Stripe checkout as a record. */
  terms?: { url: string; acceptedAt: string }
  promoCode?: string
  /** 'eu' = only ever store the site in the EU. */
  dataLocation?: DataJurisdiction | null
}

/** Records the sign-up and returns the Stripe Checkout URL to send the customer to. */
export async function startHostingCheckout(ctx: HostingContext, req: HostingCheckoutRequest): Promise<{ url: string; id: string }> {
  const { db, primary, primaryEvent } = ctx
  if (!hostingSitesDomain()) throw httpError({ status: 503, message: 'Sign-up is not open yet.' })

  const userRow = await db.query.users.findFirst({ where: eq(users.id, req.user.id), columns: { banned: true } })
  if (userRow?.banned) throw forbidden('Your account has been suspended. Please contact support.', { code: 'account_banned' })

  const plan = await db.query.hostingPlans.findFirst({ where: and(eq(hostingPlans.id, req.planId), eq(hostingPlans.isPublic, true)) })
  const priceId = req.interval === 'month' ? plan?.stripePriceMonthlyId : plan?.stripePriceYearlyId
  if (!plan || !priceId) throw validationError("That plan isn't available. Please choose another.")

  // Checked before anyone pays: an EU site is never created anywhere else (provisionHostedSite()).
  if (req.dataLocation === 'eu') {
    if (!plan.allowEuStorage) throw validationError("That plan doesn't include EU data storage. Please choose another plan, or standard storage.")
    const place = await pickEuPlace(primaryEvent, plan.defaultPoolId)
    if (!place?.hasRoom) {
      await tellOperator(ctx, 'EU sign-up turned away', `${req.user.email} wanted EU data storage on the ${plan.name} plan, but no EU pool has room or can be reached. Nothing was charged. See Super Admin → Pools.`, '/admin/super/pools')
      throw conflict("EU data storage isn't available right now, so we haven't charged you. Please try again later, or choose standard storage.", { code: 'eu_unavailable' })
    }
  }

  const subdomain = normalizeSubdomain(req.subdomain)
  const check = await checkSubdomain(db, subdomain, req.user.id)
  if (!check.available) throw validationError(check.reason ?? 'That address is not available.')

  const billingOpts = await hostingBillingOptions(db)
  const stripe = await getStripeProvider(primaryEvent)
  let promotionCodeId: string | undefined
  if (req.promoCode) {
    if (!billingOpts.allowPromoCodes) throw validationError('Promotion codes are not enabled.')
    const promo = await stripe.resolvePromotionCode(req.promoCode)
    if (!promo) throw validationError('That promotion code is invalid or expired.')
    promotionCodeId = promo.id
  }

  const customer = await syncPaymentProvider('Stripe', 'find customer', async () =>
    (await stripe.findHostingCustomer(req.user.email, primary.id))
    ?? (await stripe.findCustomerForSite(req.user.email, primary.id))
    ?? stripe.createHostingCustomer(req.user.email, req.user.name, primary.id))

  const id = ulid()
  await db.insert(hostingSubscriptions).values({
    id,
    ownerUserId: req.user.id,
    planId: plan.id,
    interval: req.interval,
    requestedSubdomain: subdomain,
    requestedSiteName: req.siteName,
    template: req.template,
    dataLocation: req.dataLocation ?? null,
    stripeCustomerId: customer.id,
  })

  const session = await syncPaymentProvider('Stripe', 'create checkout', () => stripe.createCheckoutSession({
    customerId: customer.id,
    priceId,
    successUrl: `${accountsUrl('/account/hosting')}?${new URLSearchParams({ welcome: id })}`,
    // Someone who picked standard storage mustn't come back to find the EU pre-selected.
    cancelUrl: `${accountsUrl('/account/hosting/new')}?${new URLSearchParams({ plan: plan.id, interval: req.interval, ...(plan.allowEuStorage ? { data: req.dataLocation ?? 'standard' } : {}) })}`,
    // `nuxflowHosting` keeps the membership webhook's hands off these (and vice versa);
    // `siteId` is the primary site, the account these payments belong to.
    metadata: {
      nuxflowHosting: '1',
      hostingSubscriptionId: id,
      siteId: primary.id,
      ownerUserId: req.user.id,
      ...(req.dataLocation ? { dataLocation: req.dataLocation } : {}),
      ...(req.terms ? { termsUrl: req.terms.url.slice(0, 500), termsAcceptedAt: req.terms.acceptedAt } : {}),
    },
    trialDays: plan.trialDays > 0 ? plan.trialDays : undefined,
    allowPromotionCodes: billingOpts.allowPromoCodes,
    promotionCodeId,
    automaticTax: billingOpts.automaticTax,
    taxIdCollection: billingOpts.taxIdCollection,
    subscriptionDescription: `${req.siteName} (${check.domain})`,
    // Flexible billing is what lets Stripe pause (rather than cancel) a subscription
    // whose payments failed, and resume it once the customer pays.
    flexibleBilling: true,
  }))
  await db.update(hostingSubscriptions).set({ stripeCheckoutSessionId: session.id }).where(eq(hostingSubscriptions.id, id))
  if (!session.url) throw httpError({ status: 502, message: 'Stripe did not return a checkout page.' })
  return { url: session.url, id }
}

/**
 * Starts a fresh Stripe Checkout for a cancelled/ended hosting subscription so the customer
 * can restart their existing site without losing data. When Checkout completes, the webhook
 * matches `metadata.hostingSubscriptionId` and calls `reopenSite()` automatically.
 */
export async function restartHostingSubscription(
  ctx: HostingContext,
  req: { subscriptionId: string; planId?: string; interval?: 'month' | 'year'; promoCode?: string; user: { id: string; email: string; name: string } },
): Promise<{ url: string; id: string }> {
  const { db, primary, primaryEvent } = ctx
  const userRow = await db.query.users.findFirst({ where: eq(users.id, req.user.id), columns: { banned: true } })
  if (userRow?.banned) throw forbidden('Your account has been suspended. Please contact support.', { code: 'account_banned' })

  const row = await db.query.hostingSubscriptions.findFirst({
    where: and(eq(hostingSubscriptions.id, req.subscriptionId), eq(hostingSubscriptions.ownerUserId, req.user.id)),
  })
  if (!row) throw notFound('Subscription not found.')
  if (!row.hostedSiteId) throw validationError('This subscription has no site to restart. Start a new site instead.')

  const site = await findSite(primaryEvent, row.hostedSiteId)
  if (!site) throw conflict('This site has already been deleted and cannot be restarted. Start a new site instead.')
  if (site.status === 'suspended') throw forbidden('This site has been suspended. Please contact support.')
  if (row.status === 'paused') {
    throw conflict('This subscription is paused due to an unpaid invoice. Open Billing to pay the outstanding invoice and your site will reopen automatically.')
  }
  if (row.status !== 'canceled' && row.status !== 'unpaid' && !row.pausedForNonPayment) {
    throw validationError('This subscription is already active.')
  }

  const targetPlanId = req.planId ?? row.planId
  const targetInterval = req.interval ?? row.interval
  const plan = targetPlanId
    ? await db.query.hostingPlans.findFirst({ where: eq(hostingPlans.id, targetPlanId) })
    : null
  if (req.planId && !plan?.isPublic) {
    throw validationError('That plan is not available for self-service restart.')
  }
  const priceId = targetInterval === 'year'
    ? (plan?.stripePriceYearlyId ?? plan?.stripePriceMonthlyId)
    : (plan?.stripePriceMonthlyId ?? plan?.stripePriceYearlyId)
  if (!plan || !priceId) {
    throw validationError('Your previous plan is no longer available for self-service restart. Please contact support.')
  }

  const billingOpts = await hostingBillingOptions(db)
  const stripe = await getStripeProvider(primaryEvent)
  let promotionCodeId: string | undefined
  if (req.promoCode) {
    if (!billingOpts.allowPromoCodes) throw validationError('Promotion codes are not enabled.')
    const promo = await stripe.resolvePromotionCode(req.promoCode)
    if (!promo) throw validationError('That promotion code is invalid or expired.')
    promotionCodeId = promo.id
  }

  const customerId = row.stripeCustomerId
    || (await syncPaymentProvider('Stripe', 'find customer', async () =>
      (await stripe.findHostingCustomer(req.user.email, primary.id))
      ?? (await stripe.findCustomerForSite(req.user.email, primary.id))
      ?? stripe.createHostingCustomer(req.user.email, req.user.name, primary.id))).id

  const session = await syncPaymentProvider('Stripe', 'create restart checkout', () => stripe.createCheckoutSession({
    customerId,
    priceId,
    successUrl: `${accountsUrl('/account/hosting')}?${new URLSearchParams({ restarted: row.id })}`,
    cancelUrl: accountsUrl('/account/hosting'),
    metadata: {
      nuxflowHosting: '1',
      hostingSubscriptionId: row.id,
      siteId: primary.id,
      ownerUserId: req.user.id,
      restarted: '1',
    },
    allowPromotionCodes: billingOpts.allowPromoCodes,
    promotionCodeId,
    automaticTax: billingOpts.automaticTax,
    taxIdCollection: billingOpts.taxIdCollection,
    subscriptionDescription: `${site.name} (${site.domain})`,
    flexibleBilling: true,
  }))
  await db.update(hostingSubscriptions)
    .set({ stripeCheckoutSessionId: session.id, stripeCustomerId: customerId })
    .where(eq(hostingSubscriptions.id, row.id))
  if (!session.url) throw httpError({ status: 502, message: 'Stripe did not return a checkout page.' })
  return { url: session.url, id: row.id }
}

// ── Webhook sync ─────────────────────────────────────────────────────────────

/** Is this Stripe object one of ours (made by startHostingCheckout)? */
export function isHostingStripeObject(obj: { metadata?: Record<string, string> | null }): boolean {
  return obj.metadata?.nuxflowHosting === '1'
}

function iso(seconds: number | null | undefined): string | null {
  return seconds ? new Date(seconds * 1000).toISOString() : null
}

/**
 * Applies Stripe's current view of a subscription: plan changes, status, and what that
 * means for the site (create it, pause it, reopen it). Safe to run any number of times
 * for the same state — Stripe redelivers webhooks and sends several per checkout.
 */
export async function syncHostingSubscription(ctx: HostingContext, sub: Stripe.Subscription, opts: { invoiceUrl?: string | null } = {}): Promise<HostingSubscription | null> {
  const { db } = ctx
  const byStripeId = await db.query.hostingSubscriptions.findFirst({ where: eq(hostingSubscriptions.stripeSubscriptionId, sub.id) })
  const row = byStripeId ?? (sub.metadata?.hostingSubscriptionId
    ? await db.query.hostingSubscriptions.findFirst({ where: eq(hostingSubscriptions.id, sub.metadata.hostingSubscriptionId) })
    : undefined)
  if (!row) {
    console.warn('[hosting] Stripe subscription with no matching sign-up:', sub.id)
    return null
  }

  const item = sub.items.data[0]
  const priceId = item?.price?.id ?? null
  let planId = row.planId
  let interval = row.interval
  if (priceId) {
    let plan = await db.query.hostingPlans.findFirst({
      where: or(eq(hostingPlans.stripePriceMonthlyId, priceId), eq(hostingPlans.stripePriceYearlyId, priceId)),
    })
    // Fallback: match by Stripe product ID when the subscriber is on a grandfathered or custom price.
    if (!plan && item?.price?.product) {
      const productId = typeof item.price.product === 'string' ? item.price.product : item.price.product.id
      if (productId) {
        plan = await db.query.hostingPlans.findFirst({ where: eq(hostingPlans.stripeProductId, productId) })
      }
    }
    if (plan) {
      planId = plan.id
      const recurringInterval = item?.price?.recurring?.interval
      interval = recurringInterval === 'year' || plan.stripePriceYearlyId === priceId ? 'year' : 'month'
    }
  }

  // Extract active discount/coupon snapshot from expanded subscription discounts.
  const rawDiscounts = (sub as unknown as { discounts?: Array<string | { coupon?: Stripe.Coupon | null; promotion_code?: string | { code?: string } | null; end?: number | null }> }).discounts ?? []
  const firstDiscount = rawDiscounts.find(d => typeof d === 'object' && d !== null && d.coupon) as
    | { coupon: Stripe.Coupon; promotion_code?: string | { code?: string } | null; end?: number | null }
    | undefined
  const coupon = firstDiscount?.coupon ?? null
  const discountCode = firstDiscount
    ? (typeof firstDiscount.promotion_code === 'object' ? firstDiscount.promotion_code?.code : null) ?? coupon?.name ?? coupon?.id ?? null
    : null

  const status = sub.status
  const live = LIVE_STATUSES.has(status)
  const ended = ENDED_STATUSES.has(status)
  const update: Partial<HostingSubscription> = {
    stripeSubscriptionId: sub.id,
    stripeCustomerId: typeof sub.customer === 'string' ? sub.customer : sub.customer.id,
    stripePriceId: priceId,
    unitAmountMinor: item?.price?.unit_amount ?? null,
    currency: item?.price?.currency ?? null,
    discountPercent: coupon?.percent_off ?? null,
    discountAmountMinor: coupon?.amount_off ?? null,
    discountCode,
    discountEndsAt: iso(firstDiscount?.end),
    status,
    planId,
    interval,
    currentPeriodEnd: iso(item?.current_period_end),
    cancelAtPeriodEnd: sub.cancel_at_period_end,
  }
  const startedFailing = status === 'past_due' && !row.pastDueSince
  if (startedFailing) update.pastDueSince = new Date().toISOString()
  if (live) {
    update.pastDueSince = null
    update.endedAt = null
    update.deletionWarnedStage = 0
  }
  else if (ended && !row.endedAt) {
    update.endedAt = new Date().toISOString()
  }

  await db.update(hostingSubscriptions)
    .set({ ...update, updatedAt: sql`(datetime('now'))` })
    .where(eq(hostingSubscriptions.id, row.id))
  let current: HostingSubscription = { ...row, ...update }

  if (current.hostedSiteId && planId !== row.planId) {
    const site = await findSite(ctx.primaryEvent, current.hostedSiteId)
    if (site?.poolId) {
      await changeSite(ctx.primaryEvent, site, { hostingPlanId: planId })
    } else {
      await db.update(sites).set({ hostingPlanId: planId, updatedAt: sql`(datetime('now'))` }).where(eq(sites.id, current.hostedSiteId))
      await refreshSitesAfterPlanChange(ctx.primaryEvent, [current.hostedSiteId])
    }
  }

  if (live) {
    if (!(await siteExists(ctx, current.hostedSiteId))) current = await provisionHostedSite(ctx, current)
    else if (current.pausedForNonPayment) await reopenSite(ctx, current)
  }
  else if (startedFailing) {
    await tellPaymentFailing(ctx, current, opts.invoiceUrl)
  }
  else if (ENDED_STATUSES.has(status) && current.hostedSiteId && !current.pausedForNonPayment) {
    await pauseSite(ctx, current)
  }
  return current
}

/** Here or in a member pool (pool-sites.ts). */
async function siteExists(ctx: HostingContext, siteId: string | null): Promise<boolean> {
  if (!siteId) return false
  return !!(await findSite(ctx.primaryEvent, siteId))
}

/**
 * Creates the customer's site: the domain they chose (or a close variant if it went in
 * the meantime), their plan, the starter content from their template, and them as its
 * admin. The site id is claimed on the sign-up row first, so two webhooks arriving
 * together can't both create a site.
 */
export async function provisionHostedSite(ctx: HostingContext, row: HostingSubscription): Promise<HostingSubscription> {
  const { db } = ctx
  let siteId = row.hostedSiteId
  if (!siteId) {
    const [claimed] = await db.update(hostingSubscriptions)
      .set({ hostedSiteId: ulid() })
      .where(and(eq(hostingSubscriptions.id, row.id), isNull(hostingSubscriptions.hostedSiteId)))
      .returning({ hostedSiteId: hostingSubscriptions.hostedSiteId })
    if (!claimed) return (await db.query.hostingSubscriptions.findFirst({ where: eq(hostingSubscriptions.id, row.id) }))!
    siteId = claimed.hostedSiteId!
  }

  const base = hostingSitesDomain()
  let domain = `${row.requestedSubdomain}.${base}`
  // Taken by another site anywhere — here or in a member pool (this site's own retry is fine).
  if (await domainTaken(db, domain, siteId)) {
    domain = `${row.requestedSubdomain}-${ulid().slice(-4).toLowerCase()}.${base}`
  }

  // The plan's default pool (pool-sites.ts), when it's connected and not draining/full;
  // otherwise another available pool or here. A paying customer always gets a site.
  const plan = row.planId ? await db.query.hostingPlans.findFirst({ where: eq(hostingPlans.id, row.planId), columns: { defaultPoolId: true } }) : null
  // One who chose EU storage only ever gets a place in the EU.
  const poolId = row.dataLocation === 'eu'
    ? await euPoolFor(ctx, row, plan?.defaultPoolId ?? null)
    : await ordinaryPoolFor(ctx, plan?.defaultPoolId ?? null)
  if (poolId && poolAdminStub(ctx.primaryEvent, poolId)) {
    await placeSiteInPool(ctx.primaryEvent, {
      poolId,
      site: { id: siteId, name: row.requestedSiteName, domain, locale: 'en', timezone: 'UTC', template: row.template as SiteTemplate, hostingPlanId: row.planId },
      ownerUserId: row.ownerUserId,
      // A paying customer, signed in on the accounts origin to sign up — as the local path below.
      ownerStatus: 'existing',
      actorUserId: row.ownerUserId,
    })
  } else {
    await createLocalHostedSite(ctx, row, siteId, domain)
  }

  const owner = await db.query.users.findFirst({ where: eq(users.id, row.ownerUserId), columns: { email: true, name: true } })
  const adminUrl = `https://${domain}/_nuxflow/auth/start?${new URLSearchParams({ return_to: '/admin' })}`
  if (owner) {
    await sendQuietly(ctx, owner.email, `Your site ${row.requestedSiteName} is ready`, {
      heading: 'Your new site is ready',
      paragraphs: [
        `${row.requestedSiteName} is live at ${domain}.`,
        ...(row.dataLocation === 'eu' ? ['Its database and files are stored in the EU, as you asked.'] : []),
        'Open the admin to choose a design, add your pages, or let the AI draft a first version for you.',
        'Billing, invoices and your plan are under My hosting in your account, any time.',
      ],
      action: { label: 'Open your site', url: adminUrl },
    })
  }
  await tellOperator(ctx, `New site: ${row.requestedSiteName}`, `${owner?.email ?? 'A customer'} signed up and ${domain} was created.`, `https://${domain}`)
  return { ...row, hostedSiteId: siteId }
}

/** The pool for an ordinary sign-up, or null for this control plane. Tells the operator when it isn't the plan's own. */
async function ordinaryPoolFor(ctx: HostingContext, preferredPoolId: string | null): Promise<string | null> {
  const picked = await pickAvailablePool(ctx.primaryEvent, preferredPoolId)
  if (picked.reason) await tellOperator(ctx, 'Pool fallback during sign-up', picked.reason)
  return picked.poolId
}

/**
 * The EU pool for a customer who has paid for EU storage, or null for a control plane that
 * is itself in the EU. One that filled up since checkout still takes them. With nothing in
 * the EU to reach, this throws rather than put the site elsewhere: Stripe sends the webhook
 * again for days, and each time tries again.
 */
async function euPoolFor(ctx: HostingContext, row: HostingSubscription, preferredPoolId: string | null): Promise<string | null> {
  const place = await pickEuPlace(ctx.primaryEvent, preferredPoolId)
  if (!place) {
    await tellOperator(ctx, `Waiting for an EU pool: ${row.requestedSiteName}`, 'A customer has paid for a site stored in the EU, but no EU pool can be reached, so it hasn\'t been created. It\'s tried again each time Stripe resends the payment. Check Super Admin → Pools.', '/admin/super/pools')
    throw httpError({ status: 503, message: 'No EU pool can be reached, so the site wasn\'t created.' })
  }
  if (!place.hasRoom) {
    await tellOperator(ctx, 'EU pool over its limit', `${row.requestedSiteName} was put in "${place.poolId}", which is full or draining: no other EU pool has room, and the customer had already paid.`, '/admin/super/pools')
  }
  return place.poolId
}

/** A hosting sign-up's site on this control plane: the site, its starter content, the owner as admin. */
async function createLocalHostedSite(ctx: HostingContext, row: HostingSubscription, siteId: string, domain: string): Promise<void> {
  const { db } = ctx
  await db.insert(sites).values({
    id: siteId,
    name: row.requestedSiteName,
    domain,
    locale: 'en',
    timezone: 'UTC',
    status: 'active',
    setupCompleted: true,
    hostingPlanId: row.planId,
  }).onConflictDoNothing()
  const [seeded] = await db.select({ id: contentTypes.id }).from(contentTypes).where(eq(contentTypes.siteId, siteId)).limit(1)
  if (!seeded) {
    await seedNewSite(db, { siteId, siteName: row.requestedSiteName, authorId: row.ownerUserId, template: row.template as SiteTemplate })
  }
  const role = await db.query.userSiteRoles.findFirst({ where: and(eq(userSiteRoles.userId, row.ownerUserId), eq(userSiteRoles.siteId, siteId)) })
  if (!role) await db.insert(userSiteRoles).values({ id: ulid(), userId: row.ownerUserId, siteId, role: 'admin' })
  await db.insert(auditLogs).values({
    id: ulid(),
    siteId,
    userId: row.ownerUserId,
    action: 'create',
    resource: 'site',
    resourceId: siteId,
    after: { domain, name: row.requestedSiteName, via: 'hosting_signup', hostingSubscriptionId: row.id },
  })
  clearSiteCache(domain)
}

async function pauseSite(ctx: HostingContext, row: HostingSubscription) {
  const { db } = ctx
  const site = await findSite(ctx.primaryEvent, row.hostedSiteId!)
  if (!site) return
  // A site the operator already put into maintenance or suspended stays as it is, and
  // isn't reopened automatically later.
  if (site.status === 'active' && site.poolId) {
    // In a member pool: the pool changes it (quietly — the owner gets the email below).
    await changeSite(ctx.primaryEvent, site, { status: 'maintenance' })
    await db.update(hostingSubscriptions).set({ pausedForNonPayment: true }).where(eq(hostingSubscriptions.id, row.id))
  }
  else if (site.status === 'active') {
    await db.batch([
      db.update(sites).set({ status: 'maintenance', updatedAt: sql`(datetime('now'))` }).where(eq(sites.id, row.hostedSiteId!)),
      db.update(hostingSubscriptions).set({ pausedForNonPayment: true }).where(eq(hostingSubscriptions.id, row.id)),
    ])
    clearSiteCache(site.domain)
  }
  const ended = row.status === 'canceled'
  const owner = await db.query.users.findFirst({ where: eq(users.id, row.ownerUserId), columns: { email: true } })
  if (owner) {
    await sendQuietly(ctx, owner.email, ended ? `${site.name} has been paused` : `Payment needed for ${site.name}`, {
      heading: ended ? 'Your hosting has ended' : "We couldn't take payment",
      paragraphs: [
        ended
          ? `The subscription for ${site.name} (${site.domain}) has ended, so the site is paused: visitors see a "back soon" page.`
          : `We tried several times but couldn't take payment for ${site.name} (${site.domain}), so the site is paused: visitors see a "back soon" page.`,
        ended
          ? 'Nothing has been deleted. You can still sign in and download a backup from My hosting.'
          : 'Nothing has been deleted. Pay the outstanding invoice under Billing in My hosting and the site reopens by itself. You can still sign in and download a backup.',
      ],
      action: { label: 'Go to My hosting', url: accountsUrl('/account/hosting') },
    })
  }
  await tellOperator(ctx, `Site paused: ${site.name}`, `${site.domain} was put into maintenance mode because its subscription is ${row.status}. Nothing is deleted — decide in Super Admin → Sites whether to keep, suspend or remove it.`)
}

async function reopenSite(ctx: HostingContext, row: HostingSubscription) {
  const { db } = ctx
  const site = await findSite(ctx.primaryEvent, row.hostedSiteId!)
  if (!site) return
  const writes = [db.update(hostingSubscriptions).set({ pausedForNonPayment: false }).where(eq(hostingSubscriptions.id, row.id))] as const
  if (site.status === 'maintenance' && site.poolId) {
    await changeSite(ctx.primaryEvent, site, { status: 'active' })
    await db.batch(writes)
    await tellOperator(ctx, `Site reopened: ${site.name}`, `${site.domain} is paid up again and was taken out of maintenance mode.`)
  }
  else if (site.status === 'maintenance') {
    await db.batch([...writes, db.update(sites).set({ status: 'active', updatedAt: sql`(datetime('now'))` }).where(eq(sites.id, row.hostedSiteId!))])
    clearSiteCache(site.domain)
    await tellOperator(ctx, `Site reopened: ${site.name}`, `${site.domain} is paid up again and was taken out of maintenance mode.`)
  }
  else {
    await db.batch(writes)
  }
}

async function tellPaymentFailing(ctx: HostingContext, row: HostingSubscription, invoiceUrl?: string | null) {
  const { db } = ctx
  const site = row.hostedSiteId ? await findSite(ctx.primaryEvent, row.hostedSiteId).catch(() => null) : null
  const label = site ? `${site.name} (${site.domain})` : row.requestedSiteName
  const owner = await db.query.users.findFirst({ where: eq(users.id, row.ownerUserId), columns: { email: true } })
  if (owner) {
    await sendQuietly(ctx, owner.email, `Payment problem for ${site?.name ?? row.requestedSiteName}`, {
      heading: "Your last payment didn't go through",
      paragraphs: [
        `We couldn't take the payment for ${label}. Your site is still online, and the card will be tried again automatically over the next few days.`,
        "Please check your card details. If payment still can't be taken, the site will be paused (nothing is deleted).",
      ],
      action: { label: invoiceUrl ? 'Pay invoice now' : 'Update payment details', url: invoiceUrl || accountsUrl('/account/hosting') },
    })
  }
  await tellOperator(ctx, `Payment failing: ${site?.name ?? row.requestedSiteName}`, `Stripe couldn't take payment for ${label} and is retrying. The site stays up for now.`)
}

/** Marks an expired Checkout session so the requested subdomain is freed immediately. */
export async function expireHostingCheckout(ctx: HostingContext, hostingSubscriptionId: string): Promise<void> {
  await ctx.db.update(hostingSubscriptions)
    .set({ status: 'incomplete_expired', updatedAt: sql`(datetime('now'))` })
    .where(and(eq(hostingSubscriptions.id, hostingSubscriptionId), eq(hostingSubscriptions.status, 'checkout'), isNull(hostingSubscriptions.hostedSiteId)))
}

/** Sends a 3-day trial-ending reminder email to the site owner. */
export async function notifyTrialWillEnd(ctx: HostingContext, sub: Stripe.Subscription): Promise<void> {
  const row = await ctx.db.query.hostingSubscriptions.findFirst({
    where: eq(hostingSubscriptions.stripeSubscriptionId, sub.id),
  })
  if (!row) return
  const owner = await ctx.db.query.users.findFirst({ where: eq(users.id, row.ownerUserId), columns: { email: true } })
  if (!owner) return
  const site = row.hostedSiteId ? await findSite(ctx.primaryEvent, row.hostedSiteId).catch(() => null) : null
  const label = site ? `${site.name} (${site.domain})` : row.requestedSiteName
  const trialEnd = sub.trial_end ? new Date(sub.trial_end * 1000).toLocaleDateString('en-GB', { dateStyle: 'medium' }) : 'soon'
  await sendQuietly(ctx, owner.email, `Your free trial for ${site?.name ?? row.requestedSiteName} ends ${trialEnd}`, {
    heading: 'Your free trial is ending soon',
    paragraphs: [
      `Your free trial for ${label} ends on ${trialEnd}. Your subscription will then renew automatically.`,
      'You can review your billing details, change plan, or cancel anytime from My hosting.',
    ],
    action: { label: 'Manage billing', url: accountsUrl('/account/hosting') },
  })
}

/** Sends a 3DS / SCA verification email when Stripe requires customer action on a renewal invoice. */
export async function notifyPaymentActionRequired(ctx: HostingContext, stripeSubId: string, invoiceUrl?: string | null): Promise<void> {
  const row = await ctx.db.query.hostingSubscriptions.findFirst({
    where: eq(hostingSubscriptions.stripeSubscriptionId, stripeSubId),
  })
  if (!row) return
  const owner = await ctx.db.query.users.findFirst({ where: eq(users.id, row.ownerUserId), columns: { email: true } })
  if (!owner) return
  const site = row.hostedSiteId ? await findSite(ctx.primaryEvent, row.hostedSiteId).catch(() => null) : null
  const label = site ? `${site.name} (${site.domain})` : row.requestedSiteName
  await sendQuietly(ctx, owner.email, `Action required: confirm payment for ${site?.name ?? row.requestedSiteName}`, {
    heading: 'Your bank needs you to confirm a payment',
    paragraphs: [
      `Your card issuer requires extra verification (such as 3D Secure) to complete the renewal payment for ${label}.`,
      'Please confirm the payment using the link below so your site stays online.',
    ],
    action: { label: 'Confirm payment', url: invoiceUrl || accountsUrl('/account/hosting') },
  })
}

/**
 * A failed renewal: sync the subscription, which tells the owner and the operator once, when
 * it first goes past due — with the invoice link when this event is what got there first.
 * Stripe sends this event on every retry, so it must never send anything of its own.
 */
export async function notifyInvoicePaymentFailed(ctx: HostingContext, sub: Stripe.Subscription, invoiceUrl?: string | null): Promise<void> {
  await syncHostingSubscription(ctx, sub, { invoiceUrl })
}

async function sendQuietly(ctx: HostingContext, to: string, subject: string, template: Parameters<typeof sendTemplatedEmail>[1]['template']) {
  try {
    await sendTemplatedEmail(ctx.primaryEvent, { to, subject, category: 'billing', template })
  }
  catch (err) {
    console.error('[hosting] Customer email failed:', subject, err)
  }
}

async function tellOperator(ctx: HostingContext, title: string, body: string, pushUrl = '/admin/super/sites') {
  try {
    await notifySiteRole(ctx.primaryEvent, {
      siteId: ctx.primary.id,
      minRole: 'super_admin',
      type: 'system.hosting',
      title,
      body,
      pushUrl,
      sendEmailNotification: true,
      sendPush: true,
    })
  }
  catch (err) {
    console.error('[hosting] Operator notification failed:', title, err)
  }
}

// ── Customer area ────────────────────────────────────────────────────────────

/** A customer's sign-ups with their sites, newest first — the "My hosting" page. */
export async function listCustomerHosting(db: Db, userId: string, event?: H3Event): Promise<CustomerHostedSite[]> {
  const rows = await db.select({
    sub: hostingSubscriptions,
    site: { id: sites.id, name: sites.name, domain: sites.domain, status: sites.status },
    plan: { id: hostingPlans.id, name: hostingPlans.name, allowEuStorage: hostingPlans.allowEuStorage },
  })
    .from(hostingSubscriptions)
    .leftJoin(sites, eq(sites.id, hostingSubscriptions.hostedSiteId))
    .leftJoin(hostingPlans, eq(hostingPlans.id, hostingSubscriptions.planId))
    .where(and(eq(hostingSubscriptions.ownerUserId, userId), or(ne(hostingSubscriptions.status, 'checkout'), isNotNull(hostingSubscriptions.hostedSiteId))))
    .orderBy(sql`${hostingSubscriptions.createdAt} desc`)
  // A site in a member pool isn't in this database: ask its pool (pool-sites.ts).
  const inPools = new Map<string, { id: string; name: string; domain: string; status: string }>()
  const poolOf = new Map<string, string | null>()
  if (event) {
    for (const { sub, site } of rows) {
      if (!sub.hostedSiteId || site?.id) continue
      const found = await findSite(event, sub.hostedSiteId).catch(() => null)
      if (found) poolOf.set(sub.hostedSiteId, found.poolId)
      if (found) inPools.set(sub.hostedSiteId, { id: found.id, name: found.name, domain: found.domain, status: found.status })
    }
  }
  const retentionDays = await hostingEndedRetentionDays(db)
  const locations = event && rows.some(r => r.sub.hostedSiteId) ? await cachedDataLocations(event) : null
  return rows.map(({ sub, site, plan }) => ({
    id: sub.id,
    status: sub.status,
    interval: sub.interval,
    plan: plan?.id ? { id: plan.id, name: plan.name } : null,
    site: site?.id ? site : (sub.hostedSiteId && inPools.get(sub.hostedSiteId)) || null,
    requestedSiteName: sub.requestedSiteName,
    storedIn: site?.id
      ? locationOf(locations, null)
      : sub.hostedSiteId && poolOf.has(sub.hostedSiteId) ? locationOf(locations, poolOf.get(sub.hostedSiteId)) : undefined,
    euRequested: sub.dataLocation === 'eu',
    euAllowed: plan?.allowEuStorage === true,
    currentPeriodEnd: sub.currentPeriodEnd,
    cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
    pastDueSince: sub.pastDueSince,
    paused: sub.pausedForNonPayment,
    billedAmountMinor: sub.unitAmountMinor ?? null,
    billedCurrency: sub.currency ?? null,
    discountPercent: sub.discountPercent ?? null,
    discountAmountMinor: sub.discountAmountMinor ?? null,
    discountCode: sub.discountCode ?? null,
    discountEndsAt: sub.discountEndsAt ?? null,
    scheduledDeletionAt: site?.id || (sub.hostedSiteId && inPools.get(sub.hostedSiteId))
      ? computeScheduledDeletionAt(sub, retentionDays)
      : null,
  }))
}

/**
 * My hosting → "Request EU storage": notes that the customer wants it and tells the
 * operator, who makes the move (Super Admin → Sites → Move), since the site is in
 * maintenance while it's copied. Asking twice changes nothing.
 */
export async function requestEuStorage(ctx: HostingContext, req: { subscriptionId: string; user: { id: string; email: string } }): Promise<{ requested: true }> {
  const { db } = ctx
  const row = await db.query.hostingSubscriptions.findFirst({
    where: and(eq(hostingSubscriptions.id, req.subscriptionId), eq(hostingSubscriptions.ownerUserId, req.user.id)),
  })
  const site = row?.hostedSiteId ? await findSite(ctx.primaryEvent, row.hostedSiteId) : null
  if (!row || !site) throw notFound('Site not found.')
  if (ENDED_STATUSES.has(row.status)) throw conflict('Restart your plan first.')
  const plan = await db.query.hostingPlans.findFirst({ where: eq(hostingPlans.id, row.planId), columns: { allowEuStorage: true } })
  if (!plan?.allowEuStorage) throw forbidden("Your plan doesn't include EU data storage.", { code: 'plan_feature' })
  if (locationOf(await dataLocations(ctx.primaryEvent), site.poolId) === 'eu') throw conflict('This site is already stored in the EU.')

  const [first] = await db.update(hostingSubscriptions)
    .set({ dataLocation: 'eu', updatedAt: sql`(datetime('now'))` })
    .where(and(eq(hostingSubscriptions.id, row.id), isNull(hostingSubscriptions.dataLocation)))
    .returning({ id: hostingSubscriptions.id })
  if (first) {
    await tellOperator(ctx, `EU storage requested: ${site.name}`, `${req.user.email} asked for ${site.domain} to be stored in the EU. Agree a time with them (visitors see the maintenance page while it moves), then use Move in Super Admin → Sites and pick a place marked (EU).`)
  }
  return { requested: true }
}

/**
 * Called before a site is deleted: ends its hosting subscription now, so the customer
 * isn't charged for a site that's gone. Every subscription that hasn't already ended counts,
 * `paused` included: paying a paused one's invoice later would otherwise restart billing and
 * make the webhook provision a fresh site under the deleted one's id. Throws when Stripe can't be reached — better to
 * refuse the deletion than to keep billing for nothing.
 */
export async function cancelHostingForDeletedSite(event: H3Event, siteId: string): Promise<void> {
  const db = useDb(event)
  const rows = await db.select().from(hostingSubscriptions)
    .where(and(eq(hostingSubscriptions.hostedSiteId, siteId), notInArray(hostingSubscriptions.status, ['canceled', 'incomplete_expired'])))
  if (!rows.length) return
  const primary = await getPrimarySite(event)
  const stripe = primary ? await resolveStripeProvider(eventForSite(event, primary.id)) : null
  for (const row of rows) {
    if (!row.stripeSubscriptionId) {
      if (row.stripeCheckoutSessionId && stripe && row.status === 'checkout') {
        await stripe.expireCheckoutSession(row.stripeCheckoutSessionId).catch(() => {})
      }
      await db.update(hostingSubscriptions)
        .set({ status: 'canceled', pausedForNonPayment: false, endedAt: sql`COALESCE(${hostingSubscriptions.endedAt}, datetime('now'))`, updatedAt: sql`(datetime('now'))` })
        .where(eq(hostingSubscriptions.id, row.id))
      continue
    }
    if (!stripe) throw conflict("This site has a hosting subscription, but Stripe isn't set up on the main site to cancel it. Cancel it in Stripe first.")
    try {
      await stripe.cancelSubscriptionNow(row.stripeSubscriptionId)
    }
    catch (err) {
      throw conflict(`Couldn't cancel this site's Stripe subscription (${(err as Error).message}). Cancel it in Stripe first, then delete the site.`)
    }
    await db.update(hostingSubscriptions)
      .set({ status: 'canceled', pausedForNonPayment: false, endedAt: sql`COALESCE(${hostingSubscriptions.endedAt}, datetime('now'))`, updatedAt: sql`(datetime('now'))` })
      .where(eq(hostingSubscriptions.id, row.id))
  }
}
