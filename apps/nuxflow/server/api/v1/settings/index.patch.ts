import { defineEventHandler } from 'h3'
import { COOKIE_BANNER_KEY, parseCookieBannerSettings } from '../../../../shared/lib/cookie-banner'
import { BOOKING_CHECKOUT_KEY, parseBookingCheckout } from '../../../../shared/lib/booking-checkout'
import { PRIVACY_SETTINGS_KEY, parsePrivacySettings } from '../../../../shared/lib/privacy-settings'
import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { requireRole, isSuperAdminOnSite } from '../../../utils/permissions'
import { sites } from '@nuxflow/db/schema'
import { eq, sql } from 'drizzle-orm'
import { resolveStringSetting, resolveBooleanSetting, batchSaveSettings, isOllamaAvailable, SERVER_MANAGED_SETTING_KEYS } from '../../../utils/settings'
import { normalizeDomain } from '../../../utils/domain'
import { domainTaken } from '../../../utils/site-admin'
import { siteLocaleSchema, siteTimezoneSchema } from '../../../utils/site-fields'
import { clearSiteCache } from '../../../utils/site-resolution'
import { clearAppearanceCache } from '../../../utils/appearance-cache'
import { writeAuditLog } from '../../../utils/audit'
import { aiAssistSchema, aiAuditDetails, auditAction } from '../../../utils/ai-provenance'
import { purgeEdgeCache, purgeAllPublicPages } from '../../../utils/edge-cache'
import { waitUntil } from '../../../utils/cf-env'
import { clearSeoSettingsCache, getSeoSettings } from '../../../utils/seo'
import { normalizeSeoSettings } from '../../../utils/seo-settings-schema'
import { generateIndexNowKey } from '../../../utils/indexnow'
import { isPrimarySite } from '../../../utils/site-info'
import { planIncludes } from '../../../utils/hosting-plans'
import { requireSiteId } from '../../../utils/site-context'
import { isMemberPool, POOL_PLATFORM_SETTINGS, requireControlPlane } from '../../../utils/control-plane'
import { pushSettingsToPools } from '../../../utils/pools'
import { assertDemoAllowsSettings } from '../../../utils/demo-mode'
import { inlineImageProblem } from '../../../utils/inline-images'
import { normalizeR2BaseUrl, rewriteR2PublicUrl } from '../../../utils/media-references'
import { parseSiteTranslations, SITE_TRANSLATIONS_KEY } from '../../../../shared/lib/site-translations'
import { assertSiteMayReopen } from '../../../utils/hosting-hold'
import { BUSINESS_SETTING_KEY, normalizeBusinessSetting } from '../../../utils/business'
import { PODCAST_SETTING_KEY, normalizePodcastSetting } from '../../../utils/podcast'
import { APPOINTMENT_SETTINGS_KEY, normalizeAppointmentSetting } from '../../../utils/appointments/shared'
import { getChatbotSettings, normalizeChatbotSetting } from '../../../utils/chatbot'
import { CHATBOT_SETTING_KEY } from '../../../../shared/lib/chatbot'
import { COMMENTS_AUTO_CLOSE_DAYS_KEY, COMMENTS_ENABLED_KEY, MAX_AUTO_CLOSE_DAYS } from '../../../utils/comment-settings'
import { hasStrongAuth, REQUIRE_STAFF_2FA_KEY } from '../../../utils/two-factor-policy'

const bodySchema = z.object({
  // Site columns
  name: z.string().min(1).max(100).optional(),
  domain: z.string().min(1).max(100).optional(),
  locale: siteLocaleSchema.optional(),
  timezone: siteTimezoneSchema.optional(),
  status: z.enum(['active', 'maintenance']).optional(),
  // Site settings (key-value store)
  settings: z.record(z.string(), z.unknown()).optional(),
  // Set when the person is applying a change the admin AI helper suggested (ai-provenance.ts).
  aiAssist: aiAssistSchema.optional(),
  // AI settings (Settings → AI saves these on their own)
  ai: z.object({
    enabled: z.boolean().optional(),
    provider: z.string().optional(),
    modelFast: z.string().max(120).optional(),
    modelSmart: z.string().max(120).optional(),
    openaiApiKey: z.string().optional(),
    anthropicApiKey: z.string().optional(),
    geminiApiKey: z.string().optional(),
    deepseekApiKey: z.string().optional(),
    ollamaBaseUrl: z.string().optional(),
    ollamaModel: z.string().optional(),
    gatewayId: z.string().optional(),
    gatewayToken: z.string().optional(),
  }).optional(),
  // Cloudflare media settings
  cloudflare: z.object({
    accountId: z.string().optional(),
    streamToken: z.string().optional(),
    imagesToken: z.string().optional(),
    imagesDeliveryUrl: z.string().optional(),
  }).optional(),
  // Media storage — per-site override of the R2 public URL env-var fallback in
  // nuxt.config.ts, resolved the same way as the Cloudflare settings above.
  media: z.object({
    r2PublicUrl: z.string().optional(),
    enableImageTransformations: z.boolean().optional(),
  }).optional(),
  // Per-site Google/GitHub OAuth app credentials — per-site overrides of the
  // NUXT_GOOGLE_CLIENT_ID etc. env-var fallbacks, same resolveSetting() pattern
  // as everything else on this page.
  auth: z.object({
    googleClientId: z.string().optional(),
    googleClientSecret: z.string().optional(),
    githubClientId: z.string().optional(),
    githubClientSecret: z.string().optional(),
    // Require Turnstile on password sign-in/reset for the whole deployment (sign-in-captcha.ts).
    turnstileSignIn: z.boolean().optional(),
  }).optional(),
})

// Email providers the Settings → Email tab offers (email.ts sendEmailWithConfig()).
const EMAIL_PROVIDERS = new Set(['console', 'cloudflare', 'resend', 'brevo', 'zepto'])

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const body = await parseBody(event, bodySchema)
  // Nothing it knows about: a body like {"media.x": true} (keys not under `settings`) was
  // answered {success:true} and saved nothing (QA GAP-021).
  if (Object.values(body).every(v => v === undefined)) {
    throw validationError('Nothing to save. Send site settings as { "settings": { "key": value } }.')
  }
  assertDemoAllowsSettings(event, body)
  // Logo, favicon and share image are media-library URLs, never the image itself.
  const imageProblem = inlineImageProblem(body)
  if (imageProblem) throw validationError(imageProblem)

  const reserved = Object.keys(body.settings ?? {}).filter(k => SERVER_MANAGED_SETTING_KEYS.has(k))
  if (reserved.length) throw badRequest(`These settings are managed by NuxFlow and can't be set directly: ${reserved.join(', ')}`)

  const rawRequireStaff2fa = body.settings?.[REQUIRE_STAFF_2FA_KEY]
  if ((rawRequireStaff2fa === 'true' || rawRequireStaff2fa === true) && !(await hasStrongAuth(db, userId))) {
    throw validationError('Turn on two-step sign-in or add a passkey on your own account before requiring it for staff.')
  }

  // Which domain a site answers on is platform routing, not site configuration: the
  // domain has to be routed to this Worker by the operator, and a site admin choosing
  // any value could squat a domain the operator is about to assign to another tenant
  // (whose traffic would then resolve to this site). Only a super admin of this site —
  // in practice the operator on their own install — may change it here; tenants' domains
  // are managed from Admin → Super Admin → Sites.
  if (body.domain !== undefined) {
    const normalized = normalizeDomain(body.domain)
    if (!normalized) throw validationError('Enter a valid domain, e.g. example.com')
    const current = await db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { domain: true } })
    if (normalized === current?.domain) {
      body.domain = undefined
    } else {
      // In a member pool the control plane's site directory decides which site an address
      // reaches; a change here would leave it routing the old one.
      requireControlPlane(event)
      if (!(await isSuperAdminOnSite(db, userId, siteId))) {
        throw forbidden('Only the platform operator can change a site\'s domain')
      }
      if (await domainTaken(db, normalized, siteId)) throw conflict('Another site already uses that domain')
      body.domain = normalized
    }
  }

  if (body.status === 'active') await assertSiteMayReopen(event, siteId, userId)

  const siteUpdate = {
    ...(body.name !== undefined && { name: body.name }),
    ...(body.domain !== undefined && { domain: body.domain }),
    ...(body.locale !== undefined && { locale: body.locale }),
    ...(body.timezone !== undefined && { timezone: body.timezone }),
    ...(body.status !== undefined && { status: body.status }),
  }

  if (Object.keys(siteUpdate).length > 0) {
    await db.update(sites)
      .set({ ...siteUpdate, updatedAt: sql`(datetime('now'))` })
      .where(eq(sites.id, siteId))
    // Domain/status are cached per host for site resolution, and name/domain/locale/status
    // by id in getSiteInfo() — both cleared by clearSiteCache().
    if (siteUpdate.name || siteUpdate.domain || siteUpdate.locale || siteUpdate.status) clearSiteCache()
  }

  // Collected across all sections below and written as a single atomic db.batch() at
  // the end, instead of a separate D1 round trip (existing-row lookup + insert/update)
  // per key — see batchSaveSettings()'s own doc comment for why that matters here.
  const settingEntries: [string, unknown][] = []

  if (body.settings) {
    // seo.* keys are validated/normalized (seo-settings-schema.ts); everything else
    // passes through unchanged.
    const normalized = normalizeSeoSettings(Object.entries(body.settings))
      // Settings → Business is checked here too (it has no route of its own).
      .map(([k, v]): [string, unknown] => (k === BUSINESS_SETTING_KEY ? [k, normalizeBusinessSetting(v)] : k === PODCAST_SETTING_KEY ? [k, normalizePodcastSetting(v)] : k === APPOINTMENT_SETTINGS_KEY ? [k, normalizeAppointmentSetting(v)] : k === CHATBOT_SETTING_KEY ? [k, normalizeChatbotSetting(v)] : k === COOKIE_BANNER_KEY ? [k, parseCookieBannerSettings(v)] : k === BOOKING_CHECKOUT_KEY ? [k, parseBookingCheckout(v)] : k === PRIVACY_SETTINGS_KEY ? [k, parsePrivacySettings(v)] : [k, v]))
    // Email sending: a typo here only shows up later, when every email fails.
    for (let i = 0; i < normalized.length; i++) {
      const [k, v] = normalized[i]!
      if (k === PRIVACY_SETTINGS_KEY) {
        const priv = v as ReturnType<typeof parsePrivacySettings>
        if (priv.dpoEmail && !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(priv.dpoEmail)) {
          throw validationError('The privacy / DPO email isn’t a valid address')
        }
      }
      if (k === 'email.provider' && v !== null && v !== '' && !EMAIL_PROVIDERS.has(String(v))) throw validationError(`Unknown email provider "${String(v)}"`)
      if ((k === 'email.from_address' || k === 'notificationEmail') && typeof v === 'string' && v.trim() && !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(v.trim())) {
        throw validationError(k === 'email.from_address' ? 'The "From" email address isn’t a valid address' : 'The notification email isn’t a valid address')
      }
      if (k === COMMENTS_ENABLED_KEY && v !== null && v !== undefined && v !== '') {
        normalized[i] = [k, v !== false && v !== 'false']
      }
      if (k === COMMENTS_AUTO_CLOSE_DAYS_KEY && v !== null && v !== undefined && v !== '') {
        const n = typeof v === 'number' ? v : Number(v)
        if (!Number.isInteger(n) || n < 0 || n > MAX_AUTO_CLOSE_DAYS) {
          throw validationError(`Auto-close days must be a whole number between 0 and ${MAX_AUTO_CLOSE_DAYS}`)
        }
        normalized[i] = [k, n]
      }
      if (k === 'content.stale_days' && v !== null && v !== undefined && v !== '') {
        const n = typeof v === 'number' ? v : Number(v)
        if (!Number.isInteger(n) || (n !== 0 && (n < 30 || n > 3650))) {
          throw validationError('Stale content reminder must be 0 (off) or a whole number between 30 and 3650 days')
        }
        normalized[i] = [k, n]
      }
      if (k === 'blog.posts_per_page' && v !== null && v !== undefined && v !== '') {
        const n = typeof v === 'number' ? v : Number(v)
        if (!Number.isInteger(n) || n < 1 || n > 50) {
          throw validationError('Posts per page must be a whole number between 1 and 50')
        }
        normalized[i] = [k, n]
      }
      if (k === 'site.date_format' && v !== null && v !== undefined && v !== '') {
        if (v !== 'short' && v !== 'medium' && v !== 'long' && v !== 'iso') {
          throw validationError('Date format must be short, medium, long, or iso')
        }
      }
      if (k === 'site.week_starts_on' && v !== null && v !== undefined && v !== '') {
        const n = typeof v === 'number' ? v : Number(v)
        if (n !== 0 && n !== 1) {
          throw validationError('Week start must be 0 (Sunday) or 1 (Monday)')
        }
        normalized[i] = [k, n]
      }
      if (k === SITE_TRANSLATIONS_KEY) {
        normalized[i] = [k, parseSiteTranslations(v)]
      }
    }
    settingEntries.push(...normalized)

    // Turning IndexNow on generates the site's key the first time — it's served at
    // /indexnow-key.txt and sent with every submission (utils/indexnow.ts).
    const enablingIndexNow = normalized.some(([k, v]) => k === 'seo.indexnow_enabled' && v === true)
    if (enablingIndexNow && !normalized.some(([k]) => k === 'seo.indexnow_key')) {
      const current = await getSeoSettings(db, siteId)
      if (!current.indexnowKey) settingEntries.push(['seo.indexnow_key', generateIndexNowKey()])
    }
  }

  if (body.ai) {
    const ai = body.ai
    if (ai.enabled !== undefined) settingEntries.push(['ai.enabled', ai.enabled])
    if (ai.provider !== undefined) settingEntries.push(['ai.provider', ai.provider])
    if (ai.modelFast !== undefined) settingEntries.push(['ai.model_fast', ai.modelFast.trim()])
    if (ai.modelSmart !== undefined) settingEntries.push(['ai.model_smart', ai.modelSmart.trim()])
    if (ai.openaiApiKey !== undefined) settingEntries.push(['ai.openai_api_key', ai.openaiApiKey])
    if (ai.anthropicApiKey !== undefined) settingEntries.push(['ai.anthropic_api_key', ai.anthropicApiKey])
    if (ai.geminiApiKey !== undefined) settingEntries.push(['ai.gemini_api_key', ai.geminiApiKey])
    if (ai.deepseekApiKey !== undefined) settingEntries.push(['ai.deepseek_api_key', ai.deepseekApiKey])
    if (ai.ollamaBaseUrl !== undefined) settingEntries.push(['ai.ollama_base_url', ai.ollamaBaseUrl])
    if (ai.ollamaModel !== undefined) settingEntries.push(['ai.ollama_model', ai.ollamaModel])
    if (ai.gatewayId !== undefined) settingEntries.push(['ai.gateway_id', ai.gatewayId])
    if (ai.gatewayToken !== undefined) settingEntries.push(['ai.gateway_token', ai.gatewayToken])
  }

  // Ollama isn't offered to customer sites on a hosting platform (isOllamaAvailable).
  // Checked on the collected entries, so the generic `settings` map can't get round it.
  // Only choosing it is refused: the Settings pages send the (hidden, pre-filled) Ollama
  // URL and model with every save, so those are dropped instead of failing the save.
  const isOllamaField = (k: string) => k === 'ai.ollama_base_url' || k === 'ai.ollama_model'
  if (settingEntries.some(([k, v]) => k === 'ai.provider' ? v === 'ollama' : isOllamaField(k))
    && !(await isOllamaAvailable(event))) {
    if (settingEntries.some(([k, v]) => k === 'ai.provider' && v === 'ollama')) {
      throw badRequest('Ollama isn\'t available on this site. Use Cloudflare Workers AI, or add your own key for another provider.')
    }
    for (let i = settingEntries.length - 1; i >= 0; i--) {
      if (isOllamaField(settingEntries[i]![0])) settingEntries.splice(i, 1)
    }
  }

  if (body.cloudflare) {
    const cf = body.cloudflare

    // Cloudflare Images needs the account ID, API token, AND the delivery URL together —
    // getActiveProvider() only selects the Images provider once all three are present, and
    // CloudflareImagesProvider.getUrl() builds `${deliveryUrl}/${storageKey}/public`, so a
    // missing delivery URL would otherwise silently produce a broken relative-path URL for
    // every upload instead of a clear error at save time. Resolve the values this save
    // *would* leave in place (incoming body value where provided, current effective value
    // otherwise) and reject before writing anything if that combination is incomplete.
    const [currentAccountId, currentImagesToken, currentDeliveryUrl] = await Promise.all([
      resolveStringSetting(event, 'cloudflare.account_id', 'cloudflareAccountId'),
      resolveStringSetting(event, 'cloudflare.images_token', 'cloudflareImagesToken'),
      resolveStringSetting(event, 'cloudflare.images_delivery_url', 'cloudflareImagesDeliveryUrl'),
    ])
    const nextAccountId = cf.accountId !== undefined ? cf.accountId : currentAccountId
    const nextImagesToken = cf.imagesToken !== undefined ? cf.imagesToken : currentImagesToken
    const nextDeliveryUrl = cf.imagesDeliveryUrl !== undefined ? cf.imagesDeliveryUrl : currentDeliveryUrl
    if (nextAccountId && nextImagesToken && !nextDeliveryUrl) {
      validationError('Cloudflare Images requires a delivery URL to build working image links. Set "Images delivery URL" before (or while) saving the account ID and API token — otherwise uploaded images will silently get broken URLs.')
    }

    if (cf.accountId !== undefined) settingEntries.push(['cloudflare.account_id', cf.accountId])
    if (cf.streamToken !== undefined) settingEntries.push(['cloudflare.stream_token', cf.streamToken])
    if (cf.imagesToken !== undefined) settingEntries.push(['cloudflare.images_token', cf.imagesToken])
    if (cf.imagesDeliveryUrl !== undefined) settingEntries.push(['cloudflare.images_delivery_url', cf.imagesDeliveryUrl])
  }

  let previousR2PublicUrl: string | undefined
  if (body.media) {
    const m = body.media
    if (m.r2PublicUrl !== undefined) {
      previousR2PublicUrl = await resolveStringSetting(event, 'media.r2_public_url', 'r2PublicUrl')
      settingEntries.push(['media.r2_public_url', m.r2PublicUrl])
    }
    if (m.enableImageTransformations !== undefined) settingEntries.push(['media.enable_image_transformations', m.enableImageTransformations])
  }

  // Social-login credentials belong to the primary site only (one OAuth app for the
  // deployment — see better-auth.ts). Every Settings save sends them, so a tenant's save
  // is ignored here rather than rejected.
  const socialAllowed = body.auth ? await isPrimarySite(event, siteId) : false
  if (body.auth && socialAllowed) {
    const a = body.auth
    if (a.googleClientId !== undefined) settingEntries.push(['auth.google_client_id', a.googleClientId])
    if (a.googleClientSecret !== undefined) settingEntries.push(['auth.google_client_secret', a.googleClientSecret])
    if (a.githubClientId !== undefined) settingEntries.push(['auth.github_client_id', a.githubClientId])
    if (a.githubClientSecret !== undefined) settingEntries.push(['auth.github_client_secret', a.githubClientSecret])
    if (a.turnstileSignIn !== undefined) settingEntries.push(['auth.turnstile_sign_in', a.turnstileSignIn ? 'true' : 'false'])
  }

  // Image Transformations are billed to the platform's Cloudflare zone, so on a hosting
  // platform only a plan that includes them may switch them on. Switching off is always
  // fine, and re-sending a value that's already on isn't "switching on" — the whole
  // Settings page saves at once, and a site moved to a smaller plan must still be able to
  // save (GET /api/public/site ignores the setting while the plan doesn't include it).
  if (settingEntries.some(([k, v]) => k === 'media.enable_image_transformations' && v === true)
    && !(await resolveBooleanSetting(event, 'media.enable_image_transformations'))
    && !(await planIncludes(db, siteId, 'imageTransformations'))) {
    throw forbidden('Image resizing is not included in this site\'s plan.', { code: 'plan_feature', feature: 'imageTransformations' })
  }

  // The chatbot's answers run on the platform's AI, so switching it on needs a plan that
  // includes it — same rule as above: already on (a downgraded site saving) is allowed.
  if (settingEntries.some(([k, v]) => k === CHATBOT_SETTING_KEY && (v as { enabled?: boolean }).enabled === true)
    && !(await getChatbotSettings(event)).enabled
    && !(await planIncludes(db, siteId, 'chatbot'))) {
    throw forbidden('The chatbot is not included in this site’s plan.', { code: 'plan_feature', feature: 'chatbot' })
  }

  await batchSaveSettings(event, settingEntries)
  if (settingEntries.some(([k]) => k.startsWith('seo.'))) clearSeoSettingsCache(siteId)

  // If the R2 public URL changed, rewrite existing media rows and references in content,
  // revisions, menus, themes, and settings so saved links keep working.
  if (body.media?.r2PublicUrl !== undefined && normalizeR2BaseUrl(previousR2PublicUrl) !== normalizeR2BaseUrl(body.media.r2PublicUrl)) {
    await rewriteR2PublicUrl(event, siteId, previousR2PublicUrl, body.media.r2PublicUrl).catch((err) => {
      console.error('[settings] Failed to rewrite R2 public URLs:', err)
    })
  }

  const touchedTurnstile = body.settings && ['integrations.turnstile_site_key', 'integrations.turnstile_secret_key'].some(k => k in body.settings!)
  if ((body.auth && socialAllowed) || touchedTurnstile) {
    // The Better Auth instance caches socialProviders (and the sign-in Turnstile check)
    // for 5 minutes — bust it so a change is live immediately, not after a wait.
    clearBetterAuthCache()
  }

  // If any appearance settings changed, bust the per-isolate cache so the next
  // page render picks up the new values immediately.
  const appearanceKeys = new Set([
    'theme.dark_mode',
    'theme.primary_color',
    'theme.font_sans',
    'theme.font_heading',
    'appearance.custom_head_html',
    'appearance.custom_body_html',
    'appearance.analytics_head_html',
    'appearance.marketing_head_html',
    COOKIE_BANNER_KEY,
    PRIVACY_SETTINGS_KEY,
  ])
  const touchedAppearance = body.settings && Object.keys(body.settings).some(k => appearanceKeys.has(k))
  if (touchedAppearance) clearAppearanceCache(siteId)

  // Records which keys changed, never the values — several of them (payment
  // provider keys, AI provider keys, OAuth client secrets) are secrets, and the
  // audit trail exists to answer "who changed the Stripe key and when", not to
  // become a second place those secrets are stored in plaintext.
  const changedKeys = [
    ...Object.keys(siteUpdate),
    ...(body.settings ? Object.keys(body.settings) : []),
    ...(body.ai ? Object.entries(body.ai).filter(([, v]) => v !== undefined).map(([k]) => `ai.${k}`) : []),
    ...(body.cloudflare ? Object.entries(body.cloudflare).filter(([, v]) => v !== undefined).map(([k]) => `cloudflare.${k}`) : []),
    ...(body.media ? Object.entries(body.media).filter(([, v]) => v !== undefined).map(([k]) => `media.${k}`) : []),
    ...(body.auth ? Object.entries(body.auth).filter(([, v]) => v !== undefined).map(([k]) => `auth.${k}`) : []),
  ]
  if (changedKeys.length > 0) {
    await writeAuditLog(event, userId, { action: auditAction('update', body.aiAssist), resource: 'settings', after: { keys: changedKeys, ...aiAuditDetails(body.aiAssist) } })
  }

  if (Object.keys(siteUpdate).length > 0 || body.settings) {
    await purgeEdgeCache(event, ['/api/public/site'])
  }

  // A site column (name/domain/etc.) or ANY site setting can end up rendered into every
  // single page's shared chrome — not just the three keys touchedAppearance recognizes
  // (theme.dark_mode/primary_color/font_sans); layout.header_block/footer_block are one
  // example of a setting that affects every page without being an "appearance" key. Reuse
  // the same broad condition the existing /api/public/site purge above already uses,
  // rather than trying to enumerate exactly which settings matter — a purge sweep that
  // turns out to be unnecessary is cheap (backgrounded, mostly no-ops against nothing
  // cached); a page silently left stale because a new site-wide setting wasn't added to
  // an allowlist here is a real, easy-to-miss bug.
  if (Object.keys(siteUpdate).length > 0 || body.settings) {
    waitUntil(event, purgeAllPublicPages(event, siteId).catch((err) => {
      console.error('[settings] Failed to purge page cache after settings change:', err)
    }))
  }

  // The primary site's Cloudflare account and Stream token are also the platform's (hosted
  // customers' video goes there — stream.ts), so member pools need the new values.
  if (!isMemberPool() && settingEntries.some(([k]) => Object.hasOwn(POOL_PLATFORM_SETTINGS, k)) && await isPrimarySite(event, siteId)) {
    waitUntil(event, pushSettingsToPools(event).then(() => {}, err => console.error('[settings] Sending platform settings to pools failed:', err)))
  }

  return { success: true }
})
