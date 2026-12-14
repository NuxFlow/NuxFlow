import { defineEventHandler } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import { useDb } from '../../../../utils/db'
import { requireSuperAdmin } from '../../../../utils/permissions'
import { hostingBillingOptions, hostingEndedRetentionDays, hostingSignupOptions, hostingSignupsOpen, isHostingPlatform, platformSupportOptions } from '../../../../utils/hosting-platform'
import { eventForSite, getPrimarySite } from '../../../../utils/site-info'
import { accountsUrl, isCentralAuth } from '../../../../utils/accounts-origin'
import { HOSTING_WEBHOOK_SECRET_KEY, hostingSitesDomain } from '../../../../utils/hosting-billing'
import { resolveStringSetting } from '../../../../utils/settings'
import { customDomainTarget, SAAS_TOKEN_KEY, SAAS_ZONE_KEY } from '../../../../utils/hosting-domains'
import { getAiDailyCap, platformAiCreditsToday } from '../../../../utils/ai-allowance'
import { ANALYTICS_TOKEN_KEY } from '../../../../utils/analytics'
import { getAnalyticsEngine } from '../../../../utils/cf-env'
import { getPlatformSetting, getPoolId, requireControlPlane } from '../../../../utils/control-plane'
import { PLATFORM_TURNSTILE_GRACE_MS, PLATFORM_TURNSTILE_SECRET_KEY, PLATFORM_TURNSTILE_SITE_KEY, PLATFORM_TURNSTILE_UPDATED_KEY } from '../../../../utils/turnstile'

/** Super Admin → Platform: the hosting switch, and what selling sites still needs. */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  await requireSuperAdmin(event)
  const primary = await getPrimarySite(event)
  const primaryEvent = primary ? eventForSite(event, primary.id) : null
  const db = useDb(event)
  const [hostingEnabled, signupsOpen, stripeKey, webhookSecret, cfZoneId, cfToken, target, aiDailyCap, aiCreditsToday, analyticsToken, accountId, turnstileSiteKey, turnstileSecret, turnstileUpdated] = await Promise.all([
    isHostingPlatform(db),
    hostingSignupsOpen(db),
    primaryEvent ? resolveStringSetting(primaryEvent, 'payments.stripe_secret_key', 'stripeSecretKey') : '',
    primaryEvent ? resolveStringSetting(primaryEvent, HOSTING_WEBHOOK_SECRET_KEY) : '',
    primaryEvent ? resolveStringSetting(primaryEvent, SAAS_ZONE_KEY) : '',
    primaryEvent ? resolveStringSetting(primaryEvent, SAAS_TOKEN_KEY) : '',
    primaryEvent ? customDomainTarget(primaryEvent) : '',
    getAiDailyCap(db),
    platformAiCreditsToday(db, primary?.id ?? null),
    getPlatformSetting(db, ANALYTICS_TOKEN_KEY),
    getPlatformSetting(db, 'cloudflare.account_id'),
    getPlatformSetting(db, PLATFORM_TURNSTILE_SITE_KEY),
    getPlatformSetting(db, PLATFORM_TURNSTILE_SECRET_KEY),
    getPlatformSetting(db, PLATFORM_TURNSTILE_UPDATED_KEY),
  ])
  const turnstileActiveFrom = turnstileUpdated ? new Date(Date.parse(turnstileUpdated) + PLATFORM_TURNSTILE_GRACE_MS).toISOString() : null
  const central = isCentralAuth()
  const config = useRuntimeConfig()
  return {
    // The release this Worker runs, when deployed by the release scripts (scripts/release/).
    build: {
      commit: config.buildCommit ? String(config.buildCommit) : null,
      release: config.buildRelease ? String(config.buildRelease) : null,
      // Set on a hosting platform's member pools only (control-plane.ts).
      pool: getPoolId(),
    },
    hostingEnabled,
    // Off = "Pause new hosting sign-ups": existing customers are unaffected.
    signupsOpen,
    // The sign-up's terms link and daily cap of new sign-ups (hosting-platform.ts).
    signup: await hostingSignupOptions(db),
    billing: await hostingBillingOptions(db),
    support: await platformSupportOptions(db),
    // Days an ended/paused hosted site is kept before automatic nightly deletion (null = keep forever).
    endedSiteRetentionDays: await hostingEndedRetentionDays(db),
    primarySite: primary ? { id: primary.id, name: primary.name, domain: primary.domain } : null,
    centralAuth: central,
    sitesDomain: hostingSitesDomain() || null,
    stripeConfigured: !!stripeKey,
    webhookSecretSet: !!webhookSecret,
    webhookUrl: central ? accountsUrl('/api/accounts/hosting/stripe-webhook') : null,
    signUpUrl: central ? accountsUrl('/account/hosting/new') : null,
    // Customers' own domains (Cloudflare for SaaS on the sites domain's zone).
    customDomains: {
      zoneId: cfZoneId ? String(cfZoneId) : null,
      tokenSet: !!cfToken,
      target: target || null,
    },
    // Bot protection for customer sites on the sites domain (turnstile.ts). `activeFrom`:
    // when form checks start after the last change (cached pages need time to refresh).
    turnstile: {
      siteKey: turnstileSiteKey,
      secretSet: !!turnstileSecret,
      activeFrom: turnstileSiteKey && turnstileSecret ? turnstileActiveFrom : null,
    },
    // Platform-wide daily brake on AI the platform pays for (ai-allowance.ts).
    ai: { dailyCap: aiDailyCap, creditsToday: aiCreditsToday },
    // Visitor analytics (analytics.ts): recorded through the AE binding, read back with
    // the operator's API token. Not a hosting feature — shown on every install.
    analytics: {
      recording: getAnalyticsEngine(event) !== null,
      dataset: config.analyticsDataset,
      tokenSet: !!analyticsToken,
      accountId: accountId ? String(accountId) : null,
    },
  }
})
