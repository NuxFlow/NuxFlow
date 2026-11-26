<script setup lang="ts">
import type { SiteSettingsResponse } from '#shared/lib/site-settings-types'
import type {
  GeneralState,
  AppearanceState,
  EmailState,
  IntegrationsState,
  SocialState,
  PaymentsState,
  AiState,
  CloudflareMediaState,
  R2State,
  PushState,
  SecurityState,
} from '~/types/admin-settings'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Settings' })

const { data, error: loadError, refresh } = await useFetch<SiteSettingsResponse>('/api/v1/settings')

// Danger zone deletes the whole site, which only a super admin may do (settings/index.delete.ts).
const access = useAdminAccessState()
const allTabs = [
  { label: 'General', icon: 'i-lucide-settings' },
  { label: 'Translations', icon: 'i-lucide-languages' },
  { label: 'Appearance', icon: 'i-lucide-palette' },
  { label: 'Business', icon: 'i-lucide-store' },
  { label: 'Appointments', icon: 'i-lucide-calendar-clock' },
  { label: 'Podcast', icon: 'i-lucide-podcast' },
  { label: 'Cookies', icon: 'i-lucide-cookie' },
  { label: 'Email', icon: 'i-lucide-mail' },
  { label: 'Payments', icon: 'i-lucide-credit-card' },
  { label: 'Media', icon: 'i-lucide-hard-drive' },
  { label: 'Integrations', icon: 'i-lucide-plug' },
  { label: 'AI Settings', icon: 'i-lucide-bot' },
  { label: 'Push', icon: 'i-lucide-bell' },
  { label: 'Security', icon: 'i-lucide-shield-check' },
  { label: 'Danger zone', icon: 'i-lucide-triangle-alert' },
]
const tabs = computed(() => allTabs.filter(t => t.label !== 'Danger zone' || access.value?.isSuperAdmin))
const pageLinks = [
  { label: 'API keys', icon: 'i-lucide-key-round', to: '/admin/settings/api-keys' },
  { label: 'Audit log', icon: 'i-lucide-scroll-text', to: '/admin/settings/audit-log' },
]
const route = useRoute()
const active = ref(
  tabs.value.some(t => t.label === route.query.tab)
    ? (route.query.tab as string)
    : 'General',
)

const { loading: saving, run: runSave, toast } = useAdminAction()
// Declared before the seeding watch below, which fills it (see snapshotSaveBody()).
let savedBody: ReturnType<typeof buildSaveBody> | null = null

// Each reactive object below is owned by this page and passed down to the
// corresponding tab component by reference — a child mutating e.g. `general.name`
// mutates this same object, so switching tabs (which unmounts the previously active
// tab component) never loses an edit: the data lives here, not in the child.
const general = reactive<GeneralState>({
  name: '',
  tagline: '',
  domain: '',
  locale: 'en',
  timezone: 'UTC',
  dateFormat: 'medium',
  weekStartsOn: 1,
  blogTitle: '',
  postsPerPage: 10,
  status: 'active',
  notificationEmail: '',
  allowPublicRegistration: false,
  staleContentDays: 180,
})

const appearance = reactive<AppearanceState>({
  showHeader: true,
  showSearch: true,
  showStickyHeader: true,
  showReadingTime: true,
  showToc: true,
  showListen: true,
  showShareButtons: true,
  logoSize: 'md',
  faviconUrl: '',
  logoUrl: '',
  logoDarkUrl: '',
  logoAlt: '',
  footerText: '',
  showFooterSocial: true,
  customHeadHtml: '',
  customBodyHtml: '',
})

const email = reactive<EmailState>({
  provider: 'console',
  fromAddress: '',
  fromName: '',
  resendApiKey: '',
  brevoApiKey: '',
  zeptoApiKey: '',
})

const integrations = reactive<IntegrationsState>({ turnstileSiteKey: '' })

// Per-site Google/GitHub OAuth app credentials — falls back to the
// NUXT_GOOGLE_CLIENT_ID etc. env vars when no per-site override is saved.
const social = reactive<SocialState>({
  googleClientId: '',
  googleClientSecret: '',
  githubClientId: '',
  githubClientSecret: '',
  turnstileSignIn: false,
})

const payments = reactive<PaymentsState>({
  signupsDisabled: false,
  signupsDisabledMessage: '',
  stripeSecretKey: '',
  stripeWebhookSecret: '',
  lsApiKey: '',
  lsStoreId: '',
  lsWebhookSecret: '',
  paddleApiKey: '',
  paddleVendorId: '',
  paddleWebhookSecret: '',
  paddleSandbox: false,
})

const ai = reactive<AiState>({
  enabled: true,
  // Unset means Workers AI (ai-sdk.ts), so that's what's shown until a site chooses.
  provider: 'workers-ai',
  modelFast: '',
  modelSmart: '',
  openaiApiKey: '',
  anthropicApiKey: '',
  geminiApiKey: '',
  deepseekApiKey: '',
  ollamaBaseUrl: 'http://localhost:11434',
  ollamaModel: 'llama3.2',
  gatewayId: '',
  gatewayToken: '',
})

const cloudflare = reactive<CloudflareMediaState>({
  accountId: '',
  streamToken: '',
  imagesToken: '',
  imagesDeliveryUrl: '',
  enableImageTransformations: false,
})

const r2 = reactive<R2State>({
  publicUrl: '',
})

const push = reactive<PushState>({
  vapidPublicKey: null,
  eventsContentPublished: false,
  eventsPaymentConfirmation: true,
  eventsFormSubmission: true,
})

const security = reactive<SecurityState>({
  currentPassword: '',
  newPassword: '',
  confirmPassword: '',
})

// Social login is configured once, on the primary (operator's) site — see IntegrationsTab.
const isPrimarySite = computed(() => Boolean(data.value?.site.isPrimary))

// ── Populate from API ─────────────────────────────────────────────────────────
watch(data, (d) => {
  if (!d) return
  Object.assign(general, {
    name: d.site.name,
    domain: d.site.domain,
    locale: d.site.locale,
    timezone: d.site.timezone,
    status: d.site.status,
  })
  const s = d.settings
  general.tagline = (s['site.tagline'] as string) ?? ''
  general.blogTitle = (s['blog.title'] as string) ?? ''
  const rawPerPage = Number(s['blog.posts_per_page'])
  general.postsPerPage = Number.isInteger(rawPerPage) && rawPerPage >= 1 && rawPerPage <= 50 ? rawPerPage : 10
  const rawDf = s['site.date_format']
  general.dateFormat = rawDf === 'short' || rawDf === 'long' || rawDf === 'iso' ? rawDf : 'medium'
  general.weekStartsOn = s['site.week_starts_on'] === 0 || s['site.week_starts_on'] === '0' ? 0 : 1
  general.notificationEmail = (s['notificationEmail'] as string) ?? ''
  general.allowPublicRegistration = s['auth.allow_public_registration'] === 'true'
  const rawStale = s['content.stale_days']
  general.staleContentDays = rawStale === 0 || rawStale === '0'
    ? 0
    : (Number.isInteger(Number(rawStale)) && Number(rawStale) >= 30 ? Number(rawStale) : 180)
  email.provider = (s['email.provider'] as string) ?? d.emailDefaults?.provider ?? 'console'
  email.fromAddress = (s['email.from_address'] as string) ?? ''
  email.fromName = (s['email.from_name'] as string) ?? ''
  email.resendApiKey = (s['email.resend_api_key'] as string) ?? ''
  email.brevoApiKey = (s['email.brevo_api_key'] as string) ?? ''
  email.zeptoApiKey = (s['email.zepto_api_key'] as string) ?? ''
  integrations.turnstileSiteKey = (s['integrations.turnstile_site_key'] as string) ?? ''
  social.googleClientId = (s['auth.google_client_id'] as string) ?? ''
  social.googleClientSecret = (s['auth.google_client_secret'] as string) ?? ''
  social.githubClientId = (s['auth.github_client_id'] as string) ?? ''
  social.githubClientSecret = (s['auth.github_client_secret'] as string) ?? ''
  social.turnstileSignIn = s['auth.turnstile_sign_in'] === 'true'
  appearance.showHeader = (s['frontend.show_header'] as boolean | undefined) !== false
  appearance.showSearch = (s['frontend.show_search'] as boolean | undefined) !== false
  appearance.showStickyHeader = (s['frontend.show_sticky_header'] as boolean | undefined) !== false
  appearance.showReadingTime = (s['frontend.show_reading_time'] as boolean | undefined) !== false
  appearance.showToc = (s['frontend.show_toc'] as boolean | undefined) !== false
  appearance.showListen = (s['frontend.show_listen'] as boolean | undefined) !== false
  appearance.showShareButtons = (s['frontend.show_share_buttons'] as boolean | undefined) !== false
  appearance.logoSize = ((s['frontend.logo_size'] as string | undefined) ?? 'md') as 'sm' | 'md' | 'lg'
  appearance.faviconUrl = (s['appearance.favicon_url'] as string) ?? ''
  appearance.logoUrl = (s['appearance.logo_url'] as string) ?? ''
  appearance.logoDarkUrl = (s['appearance.logo_dark_url'] as string) ?? ''
  appearance.logoAlt = (s['appearance.logo_alt'] as string) ?? ''
  appearance.footerText = (s['appearance.footer_text'] as string) ?? ''
  appearance.showFooterSocial = (s['appearance.show_footer_social'] as boolean | undefined) !== false
  appearance.customHeadHtml = (s['appearance.custom_head_html'] as string) ?? ''
  appearance.customBodyHtml = (s['appearance.custom_body_html'] as string) ?? ''

  payments.signupsDisabled = s['payments.signups_disabled'] === 'true'
  payments.signupsDisabledMessage = (s['payments.signups_disabled_message'] as string) ?? ''
  payments.stripeSecretKey = (s['payments.stripe_secret_key'] as string) ?? ''
  payments.stripeWebhookSecret = (s['payments.stripe_webhook_secret'] as string) ?? ''
  payments.lsApiKey = (s['payments.ls_api_key'] as string) ?? ''
  payments.lsStoreId = (s['payments.ls_store_id'] as string) ?? ''
  payments.lsWebhookSecret = (s['payments.ls_webhook_secret'] as string) ?? ''
  payments.paddleApiKey = (s['payments.paddle_api_key'] as string) ?? ''
  payments.paddleVendorId = (s['payments.paddle_vendor_id'] as string) ?? ''
  payments.paddleWebhookSecret = (s['payments.paddle_webhook_secret'] as string) ?? ''
  payments.paddleSandbox = s['payments.paddle_sandbox'] === 'true'

  ai.enabled = s['ai.enabled'] !== false && s['ai.enabled'] !== 'false'
  ai.provider = (s['ai.provider'] as string) ?? 'workers-ai'
  ai.modelFast = (s['ai.model_fast'] as string) ?? ''
  ai.modelSmart = (s['ai.model_smart'] as string) ?? ''
  ai.openaiApiKey = (s['ai.openai_api_key'] as string) ?? ''
  ai.anthropicApiKey = (s['ai.anthropic_api_key'] as string) ?? ''
  ai.geminiApiKey = (s['ai.gemini_api_key'] as string) ?? ''
  ai.deepseekApiKey = (s['ai.deepseek_api_key'] as string) ?? ''
  ai.ollamaBaseUrl = (s['ai.ollama_base_url'] as string) ?? 'http://localhost:11434'
  ai.ollamaModel = (s['ai.ollama_model'] as string) ?? 'llama3.2'
  ai.gatewayId = (s['ai.gateway_id'] as string) ?? ''
  ai.gatewayToken = (s['ai.gateway_token'] as string) ?? ''

  push.vapidPublicKey = (s['push.vapid_public_key'] as string) || null
  push.eventsContentPublished = s['push.events.content_published'] === 'true'
  // Same reading as the server (only 'true' is on) — these used to show as on while unset,
  // which the server treated as off.
  push.eventsPaymentConfirmation = s['push.events.payment_confirmation'] === 'true'
  push.eventsFormSubmission = s['push.events.form_submission'] === 'true'

  cloudflare.accountId = (s['cloudflare.account_id'] as string) ?? ''
  cloudflare.streamToken = (s['cloudflare.stream_token'] as string) ?? ''
  cloudflare.imagesToken = (s['cloudflare.images_token'] as string) ?? ''
  cloudflare.imagesDeliveryUrl = (s['cloudflare.images_delivery_url'] as string) ?? ''
  cloudflare.enableImageTransformations = s['media.enable_image_transformations'] === true

  r2.publicUrl = (s['media.r2_public_url'] as string) ?? ''

  // What Save compares against: the form exactly as loaded.
  snapshotSaveBody()
}, { immediate: true })

// The single shared save button, used by every tab except Push's event toggles (which
// also uses it), Security (its own password-change action), AI (its own save, so saving
// anything else can never change which provider a site uses), and Danger zone (its own
// delete action) — mirrors the single PATCH /api/v1/settings request the server always
// expects: whatever's currently in these reactive objects, regardless of which tab is
// visible, saves together in one call.
// Everything the shared Save can send, from the form as it is now.
function buildSaveBody() {
  const settingsMap: Record<string, unknown> = {
    'email.provider': email.provider,
    'email.from_address': email.fromAddress,
    'email.from_name': email.fromName,
    'email.resend_api_key': email.resendApiKey,
    'email.brevo_api_key': email.brevoApiKey,
    'email.zepto_api_key': email.zeptoApiKey,
    'integrations.turnstile_site_key': integrations.turnstileSiteKey,
    'frontend.show_header': appearance.showHeader,
    'frontend.show_search': appearance.showSearch,
    'frontend.show_sticky_header': appearance.showStickyHeader,
    'frontend.show_reading_time': appearance.showReadingTime,
    'frontend.show_toc': appearance.showToc,
    'frontend.show_listen': appearance.showListen,
    'frontend.show_share_buttons': appearance.showShareButtons,
    'frontend.logo_size': appearance.logoSize,
    'appearance.favicon_url': appearance.faviconUrl || null,
    'appearance.logo_url': appearance.logoUrl || null,
    'appearance.logo_dark_url': appearance.logoDarkUrl || null,
    'appearance.logo_alt': appearance.logoAlt.trim() || null,
    'appearance.footer_text': appearance.footerText.trim() || null,
    'appearance.show_footer_social': appearance.showFooterSocial,
    'appearance.custom_head_html': appearance.customHeadHtml || null,
    'appearance.custom_body_html': appearance.customBodyHtml || null,
    'site.tagline': general.tagline.trim() || null,
    'blog.title': general.blogTitle.trim() || null,
    'blog.posts_per_page': general.postsPerPage,
    'site.date_format': general.dateFormat,
    'site.week_starts_on': general.weekStartsOn,
    'notificationEmail': general.notificationEmail || null,
    'auth.allow_public_registration': general.allowPublicRegistration ? 'true' : 'false',
    'content.stale_days': general.staleContentDays,
    'push.events.content_published': push.eventsContentPublished ? 'true' : 'false',
    'push.events.payment_confirmation': push.eventsPaymentConfirmation ? 'true' : 'false',
    'push.events.form_submission': push.eventsFormSubmission ? 'true' : 'false',
    'payments.signups_disabled': payments.signupsDisabled ? 'true' : 'false',
    'payments.signups_disabled_message': payments.signupsDisabledMessage || null,
    'payments.stripe_secret_key': payments.stripeSecretKey,
    'payments.stripe_webhook_secret': payments.stripeWebhookSecret,
    'payments.ls_api_key': payments.lsApiKey,
    'payments.ls_store_id': payments.lsStoreId,
    'payments.ls_webhook_secret': payments.lsWebhookSecret,
    'payments.paddle_api_key': payments.paddleApiKey,
    'payments.paddle_vendor_id': payments.paddleVendorId,
    'payments.paddle_webhook_secret': payments.paddleWebhookSecret,
    'payments.paddle_sandbox': payments.paddleSandbox ? 'true' : 'false',
  }
  return {
    name: general.name,
    domain: general.domain,
    locale: general.locale,
    timezone: general.timezone,
    status: general.status,
    settings: settingsMap,
    cloudflare: {
      accountId: cloudflare.accountId,
      streamToken: cloudflare.streamToken,
      imagesToken: cloudflare.imagesToken,
      imagesDeliveryUrl: cloudflare.imagesDeliveryUrl,
    },
    media: {
      r2PublicUrl: r2.publicUrl,
      enableImageTransformations: cloudflare.enableImageTransformations,
    },
    auth: {
      googleClientId: social.googleClientId,
      googleClientSecret: social.googleClientSecret,
      githubClientId: social.githubClientId,
      githubClientSecret: social.githubClientSecret,
      turnstileSignIn: social.turnstileSignIn,
    },
  }
}

type SaveBody = ReturnType<typeof buildSaveBody>
// The body as loaded: Save sends only what differs from it. Sending everything used to write
// defaults and values shown from the server's environment (email provider, R2 URL, OAuth
// client ids…) into the site's own settings on any save, after which changes to those
// environment values were ignored.
function snapshotSaveBody() {
  savedBody = JSON.parse(JSON.stringify(buildSaveBody())) as SaveBody
}

function changedFields(current: Record<string, unknown>, before: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(current)) {
    const was = before[key]
    if (value && typeof value === 'object' && !Array.isArray(value) && was && typeof was === 'object') {
      const nested = changedFields(value as Record<string, unknown>, was as Record<string, unknown>)
      if (Object.keys(nested).length) out[key] = nested
    }
    else if (JSON.stringify(value) !== JSON.stringify(was)) out[key] = value
  }
  return out
}

async function save() {
  // After a failed load the form is all blank defaults; never save that.
  if (loadError.value) return
  const current = buildSaveBody()
  const body = savedBody ? changedFields(current as unknown as Record<string, unknown>, savedBody as unknown as Record<string, unknown>) : current
  if (!Object.keys(body).length) {
    toast.add({ title: 'Nothing to save', description: 'No settings have changed.', color: 'neutral' })
    return
  }
  await runSave(async () => {
    await $fetch<unknown>('/api/v1/settings', { method: 'PATCH', body })
    await refresh()
  }, { successTitle: 'Settings saved', errorTitle: "Couldn't save settings" })
}
</script>

<template>
  <div class="space-y-4">
    <h1 class="text-xl font-bold text-gray-900 dark:text-white">Settings</h1>

    <UAlert v-if="loadError" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(loadError, 'Could not load your settings — reload the page before saving')" />

    <div class="flex gap-6">
      <!-- Sidebar nav -->
      <nav class="w-48 shrink-0 space-y-0.5">
        <button
          v-for="tab in tabs"
          :key="tab.label"
          class="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors text-left"
          :class="active === tab.label
            ? 'bg-primary-50 text-primary-700 dark:bg-primary-950 dark:text-primary-400'
            : 'text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800'"
          @click="active = tab.label"
        >
          <UIcon :name="tab.icon" class="w-4 h-4" />
          {{ tab.label }}
        </button>
        <!-- Settings that are pages of their own rather than tabs; nothing else links to them. -->
        <div class="pt-2 mt-2 border-t border-gray-200 dark:border-gray-800 space-y-0.5">
          <NuxtLink
            v-for="link in pageLinks"
            :key="link.to"
            :to="link.to"
            class="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800"
          >
            <UIcon :name="link.icon" class="w-4 h-4" />
            {{ link.label }}
          </NuxtLink>
        </div>
      </nav>

      <!-- Tab content -->
      <div class="flex-1 space-y-4">
        <AdminSettingsGeneralTab v-if="active === 'General'" v-model:general="general" :saving="saving" :on-save="save" />
        <AdminSettingsTranslationsTab v-if="active === 'Translations'" />
        <AdminSettingsAppearanceTab v-if="active === 'Appearance'" v-model:appearance="appearance" :saving="saving" :on-save="save" />
        <AdminSettingsBusinessTab v-if="active === 'Business'" />
        <AdminSettingsAppointmentsTab v-if="active === 'Appointments'" />
        <AdminSettingsPodcastTab v-if="active === 'Podcast'" />
        <AdminSettingsCookiesTab v-if="active === 'Cookies'" />
        <AdminSettingsEmailTab v-if="active === 'Email'" v-model:email="email" :default-from="data?.emailDefaults?.fromAddress" :saving="saving" :on-save="save" />
        <AdminSettingsPaymentsTab v-if="active === 'Payments'" v-model:payments="payments" :domain="general.domain" :saving="saving" :on-save="save" />
        <AdminSettingsMediaTab v-if="active === 'Media'" v-model:cloudflare="cloudflare" v-model:r2="r2" :saving="saving" :on-save="save" :image-transformations-available="data?.imageTransformationsAvailable !== false" />
        <AdminSettingsIntegrationsTab v-if="active === 'Integrations'" v-model:integrations="integrations" v-model:social="social" :domain="general.domain" :is-primary="isPrimarySite" :saving="saving" :on-save="save" />
        <AdminSettingsAiTab v-if="active === 'AI Settings'" v-model:ai="ai" v-model:cloudflare="cloudflare" :ollama-available="data?.ollamaAvailable !== false" :hosted-ai="data?.hostedAi ?? null" :ai-usage="data?.aiUsage ?? null" />
        <AdminSettingsPushTab v-if="active === 'Push'" v-model:push="push" :saving="saving" :on-save="save" />
        <AdminSettingsSecurityTab v-if="active === 'Security'" v-model:security="security" />
        <AdminSettingsDangerZoneTab
          v-if="active === 'Danger zone' && data"
          :site-id="data.site.id"
          :site-name="data.site.name"
        />
      </div>
    </div>
  </div>
</template>
