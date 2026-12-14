import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { requireSuperAdmin } from '../../../../utils/permissions'
import { requireControlPlane } from '../../../../utils/control-plane'
import {
  clearHostingPlatformCache,
  clearHostingSignupOptionsCache,
  HOSTING_ALLOW_PROMO_CODES_KEY,
  HOSTING_AUTOMATIC_TAX_KEY,
  HOSTING_DAILY_SIGNUP_CAP_KEY,
  HOSTING_ENDED_RETENTION_DAYS_KEY,
  HOSTING_PLATFORM_SETTING_KEY,
  HOSTING_SIGNUPS_CLOSED_KEY,
  HOSTING_TAX_ID_COLLECTION_KEY,
  HOSTING_TERMS_URL_KEY,
  MAX_ENDED_RETENTION_DAYS,
  MIN_ENDED_RETENTION_DAYS,
  PLATFORM_SUPPORT_EMAIL_KEY,
  PLATFORM_SUPPORT_URL_KEY,
} from '../../../../utils/hosting-platform'
import { clearHostingPlanCache } from '../../../../utils/hosting-plans'
import { HOSTING_WEBHOOK_SECRET_KEY } from '../../../../utils/hosting-billing'
import { SAAS_TARGET_KEY, SAAS_TOKEN_KEY, SAAS_ZONE_KEY } from '../../../../utils/hosting-domains'
import { normalizeDomain } from '../../../../utils/domain'
import { eventForSite, getPrimarySite } from '../../../../utils/site-info'
import { saveSetting } from '../../../../utils/settings'
import { writeAuditLog } from '../../../../utils/audit'
import { pushSettingsToPools } from '../../../../utils/pools'
import { waitUntil } from '../../../../utils/cf-env'
import { AI_DAILY_CAP_SETTING_KEY, clearAiDailyCapCache } from '../../../../utils/ai-allowance'
import { ANALYTICS_TOKEN_KEY, clearAnalyticsCache } from '../../../../utils/analytics'
import {
  clearPlatformTurnstileCache,
  PLATFORM_TURNSTILE_SECRET_KEY,
  PLATFORM_TURNSTILE_SITE_KEY,
  PLATFORM_TURNSTILE_UPDATED_KEY,
} from '../../../../utils/turnstile'

const bodySchema = z.object({
  hostingEnabled: z.boolean().optional(),
  /** false pauses new hosting sign-ups (accounts + checkout); existing customers are unaffected. */
  signupsOpen: z.boolean().optional(),
  /** The terms of service sign-up asks people to agree to; '' removes it. */
  termsUrl: z.union([z.literal(''), z.url({ protocol: /^https?$/ }).max(500)]).optional(),
  /** Most hosting sign-ups that may start in 24 hours; null removes the cap. */
  dailySignupCap: z.number().int().min(1).max(100_000).nullable().optional(),
  /** Days an ended/paused hosted site is kept before automatic nightly deletion; null keeps forever. */
  endedSiteRetentionDays: z.number().int().min(MIN_ENDED_RETENTION_DAYS).max(MAX_ENDED_RETENTION_DAYS).nullable().optional(),
  /** Allow customers to enter Stripe Promotion Codes at checkout. */
  allowPromoCodes: z.boolean().optional(),
  /** Enable Stripe Tax & billing address collection at checkout. */
  automaticTax: z.boolean().optional(),
  /** Collect B2B VAT / Tax IDs at checkout. */
  taxIdCollection: z.boolean().optional(),
  /** Platform support email / URL shown on maintenance & suspended pages. */
  supportEmail: z.union([z.literal(''), z.email().max(200)]).optional(),
  supportUrl: z.union([z.literal(''), z.url({ protocol: /^https?$/ }).max(500)]).optional(),
  /** Stripe's signing secret for the hosting webhook (whsec_…); '' removes it. */
  stripeWebhookSecret: z.string().trim().max(200).optional(),
  /** Cloudflare for SaaS on the sites domain's zone: its zone id, an API token, the CNAME target. '' removes. */
  cfZoneId: z.string().trim().regex(/^(?:[a-f0-9]{32})?$/i, 'A zone ID is 32 letters and numbers (Cloudflare → your sites domain → Overview).').optional(),
  cfApiToken: z.string().trim().max(200).optional(),
  customDomainTarget: z.string().trim().max(253).optional(),
  /** Most AI credits all customer sites together may use per UTC day; null removes the cap. */
  aiDailyCreditCap: z.number().int().min(0).max(100_000_000).nullable().optional(),
  /** Visitor analytics: an API token with Account Analytics Read; '' removes it. */
  analyticsApiToken: z.string().trim().max(200).optional(),
  /** The Cloudflare account the Worker runs in (also used by Stream/Images); '' removes it. */
  cloudflareAccountId: z.string().trim().regex(/^(?:[a-f0-9]{32})?$/i, 'An account ID is 32 letters and numbers (Cloudflare dashboard → Account home → the ⋯ menu next to your account → Copy account ID).').optional(),
  /** Turnstile for customer sites on the sites domain (turnstile.ts); '' removes. */
  turnstileSiteKey: z.string().trim().max(200).optional(),
  turnstileSecretKey: z.string().trim().max(200).optional(),
})

/**
 * Platform settings, stored on the primary site (hosting-platform.ts). Turning hosting
 * off puts every site back on unlimited without touching their plan assignments, so
 * turning it on again restores them.
 */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  const { userId } = await requireSuperAdmin(event)
  const body = await parseBody(event, bodySchema)
  const primary = await getPrimarySite(event)
  if (!primary) throw conflict('No primary site is set, so there is nowhere to store these settings.')
  const primaryEvent = eventForSite(event, primary.id)

  if (body.hostingEnabled !== undefined) {
    await saveSetting(primaryEvent, HOSTING_PLATFORM_SETTING_KEY, body.hostingEnabled ? true : null)
    clearHostingPlatformCache()
    clearHostingPlanCache()
  }
  if (body.signupsOpen !== undefined) {
    // Stored as "closed", so unset keeps meaning open.
    await saveSetting(primaryEvent, HOSTING_SIGNUPS_CLOSED_KEY, body.signupsOpen ? null : true)
    clearHostingPlatformCache()
  }
  if (
    body.termsUrl !== undefined
    || body.dailySignupCap !== undefined
    || body.endedSiteRetentionDays !== undefined
    || body.allowPromoCodes !== undefined
    || body.automaticTax !== undefined
    || body.taxIdCollection !== undefined
    || body.supportEmail !== undefined
    || body.supportUrl !== undefined
  ) {
    if (body.termsUrl !== undefined) await saveSetting(primaryEvent, HOSTING_TERMS_URL_KEY, body.termsUrl || null)
    if (body.dailySignupCap !== undefined) await saveSetting(primaryEvent, HOSTING_DAILY_SIGNUP_CAP_KEY, body.dailySignupCap)
    if (body.endedSiteRetentionDays !== undefined) await saveSetting(primaryEvent, HOSTING_ENDED_RETENTION_DAYS_KEY, body.endedSiteRetentionDays)
    if (body.allowPromoCodes !== undefined) await saveSetting(primaryEvent, HOSTING_ALLOW_PROMO_CODES_KEY, body.allowPromoCodes)
    if (body.automaticTax !== undefined) await saveSetting(primaryEvent, HOSTING_AUTOMATIC_TAX_KEY, body.automaticTax ? true : null)
    if (body.taxIdCollection !== undefined) await saveSetting(primaryEvent, HOSTING_TAX_ID_COLLECTION_KEY, body.taxIdCollection ? true : null)
    if (body.supportEmail !== undefined) await saveSetting(primaryEvent, PLATFORM_SUPPORT_EMAIL_KEY, body.supportEmail.trim() || null)
    if (body.supportUrl !== undefined) await saveSetting(primaryEvent, PLATFORM_SUPPORT_URL_KEY, body.supportUrl.trim() || null)
    clearHostingSignupOptionsCache()
  }
  if (body.stripeWebhookSecret !== undefined) {
    if (body.stripeWebhookSecret && !body.stripeWebhookSecret.startsWith('whsec_')) {
      throw validationError('That doesn\'t look like a Stripe signing secret. It starts with whsec_.')
    }
    await saveSetting(primaryEvent, HOSTING_WEBHOOK_SECRET_KEY, body.stripeWebhookSecret || null)
  }
  if (body.cfZoneId !== undefined) await saveSetting(primaryEvent, SAAS_ZONE_KEY, body.cfZoneId.toLowerCase() || null)
  if (body.cfApiToken !== undefined) await saveSetting(primaryEvent, SAAS_TOKEN_KEY, body.cfApiToken || null)
  if (body.customDomainTarget !== undefined) {
    const target = body.customDomainTarget ? normalizeDomain(body.customDomainTarget) : ''
    if (target === null) throw validationError('Enter the CNAME target as a hostname, e.g. customers.nuxflow.site.')
    await saveSetting(primaryEvent, SAAS_TARGET_KEY, target || null)
  }
  if (body.aiDailyCreditCap !== undefined) {
    await saveSetting(primaryEvent, AI_DAILY_CAP_SETTING_KEY, body.aiDailyCreditCap)
    clearAiDailyCapCache()
  }
  if (body.analyticsApiToken !== undefined) await saveSetting(primaryEvent, ANALYTICS_TOKEN_KEY, body.analyticsApiToken || null)
  if (body.cloudflareAccountId !== undefined) await saveSetting(primaryEvent, 'cloudflare.account_id', body.cloudflareAccountId.toLowerCase() || null)
  if (body.analyticsApiToken !== undefined || body.cloudflareAccountId !== undefined) clearAnalyticsCache()
  const turnstileChanged = body.turnstileSiteKey !== undefined || body.turnstileSecretKey !== undefined
  if (turnstileChanged) {
    if (body.turnstileSiteKey !== undefined) await saveSetting(primaryEvent, PLATFORM_TURNSTILE_SITE_KEY, body.turnstileSiteKey || null)
    if (body.turnstileSecretKey !== undefined) await saveSetting(primaryEvent, PLATFORM_TURNSTILE_SECRET_KEY, body.turnstileSecretKey || null)
    // Starts the grace period: cached customer pages show the new key before it's required.
    await saveSetting(primaryEvent, PLATFORM_TURNSTILE_UPDATED_KEY, new Date().toISOString())
    clearPlatformTurnstileCache()
  }
  // Member pools keep their own copy of these (control-plane.ts) — send it on. In the
  // background: an unreachable pool mustn't fail the save, and Super Admin → Pools can resend.
  if (body.aiDailyCreditCap !== undefined || body.analyticsApiToken !== undefined || body.cloudflareAccountId !== undefined || turnstileChanged) {
    waitUntil(event, pushSettingsToPools(event))
  }
  await writeAuditLog(event, userId, {
    action: 'update',
    resource: 'platform',
    resourceId: primary.id,
    after: {
      hostingEnabled: body.hostingEnabled,
      signupsOpen: body.signupsOpen,
      termsUrl: body.termsUrl,
      dailySignupCap: body.dailySignupCap,
      endedSiteRetentionDays: body.endedSiteRetentionDays,
      stripeWebhookSecret: body.stripeWebhookSecret === undefined ? undefined : (body.stripeWebhookSecret ? 'set' : 'removed'),
      cfZoneId: body.cfZoneId,
      cfApiToken: body.cfApiToken === undefined ? undefined : (body.cfApiToken ? 'set' : 'removed'),
      customDomainTarget: body.customDomainTarget,
      aiDailyCreditCap: body.aiDailyCreditCap,
      analyticsApiToken: body.analyticsApiToken === undefined ? undefined : (body.analyticsApiToken ? 'set' : 'removed'),
      cloudflareAccountId: body.cloudflareAccountId,
      turnstileSiteKey: body.turnstileSiteKey,
      turnstileSecretKey: body.turnstileSecretKey === undefined ? undefined : (body.turnstileSecretKey ? 'set' : 'removed'),
    },
  })
  return { hostingEnabled: body.hostingEnabled }
})
