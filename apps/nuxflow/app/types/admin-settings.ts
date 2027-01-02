import type { FooterMode } from '#shared/lib/footer-mode'

// Shared reactive-state shapes for admin/settings/index.vue's tab components. Split out
// so the parent page and each tab component agree on the same types without the parent
// (a .vue page, not a module) needing to export them.

export interface GeneralState {
  name: string
  tagline: string
  domain: string
  locale: string
  timezone: string
  dateFormat: 'short' | 'medium' | 'long' | 'iso'
  weekStartsOn: 0 | 1
  blogTitle: string
  postsPerPage: number
  status: 'active' | 'maintenance'
  notificationEmail: string
  allowPublicRegistration: boolean
  requireStaff2fa: boolean
  staleContentDays: number
}

export interface AppearanceState {
  showHeader: boolean
  showSearch: boolean
  showStickyHeader: boolean
  alwaysHamburgerMenu: boolean
  showReadingTime: boolean
  showUpdatedDate: boolean
  showToc: boolean
  showListen: boolean
  showShareButtons: boolean
  logoSize: 'sm' | 'md' | 'lg'
  faviconUrl: string
  logoUrl: string
  logoDarkUrl: string
  logoAlt: string
  footerText: string
  showFooterSocial: boolean
  footerMode: FooterMode
  customHeadHtml: string
  customBodyHtml: string
  analyticsHeadHtml: string
  marketingHeadHtml: string
}

export interface EmailState {
  provider: string
  fromAddress: string
  fromName: string
  resendApiKey: string
  brevoApiKey: string
  zeptoApiKey: string
}

export interface IntegrationsState {
  turnstileSiteKey: string
  /** Masked when saved; sent back unchanged it keeps the stored value. */
  turnstileSecretKey: string
}

export interface SocialState {
  googleClientId: string
  googleClientSecret: string
  githubClientId: string
  githubClientSecret: string
  /** Require Turnstile on password sign-in and reset (primary site, deployment-wide). */
  turnstileSignIn: boolean
}

export interface PaymentsState {
  signupsDisabled: boolean
  signupsDisabledMessage: string
  stripeSecretKey: string
  stripeWebhookSecret: string
  lsApiKey: string
  lsStoreId: string
  lsWebhookSecret: string
  paddleApiKey: string
  paddleVendorId: string
  paddleWebhookSecret: string
  paddleSandbox: boolean
}

export interface AiState {
  enabled: boolean
  provider: string
  modelFast: string
  modelSmart: string
  openaiApiKey: string
  anthropicApiKey: string
  geminiApiKey: string
  deepseekApiKey: string
  ollamaBaseUrl: string
  ollamaModel: string
  gatewayId: string
  gatewayToken: string
}

export interface CloudflareMediaState {
  accountId: string
  streamToken: string
  imagesToken: string
  imagesDeliveryUrl: string
  /** Site opt-in for Cloudflare Image Transformations (/cdn-cgi/image/...) — see
   * NuxImage.vue in @nuxflow/canvas. Independent of which media storage provider (if
   * any) below is active; requires the operator to have separately enabled
   * "Image Transformations" + "Resize Images from Any Origin" for this domain in the
   * Cloudflare dashboard first. */
  enableImageTransformations: boolean
}

export interface R2State {
  publicUrl: string
}

export interface PushState {
  vapidPublicKey: string | null
  eventsContentPublished: boolean
  eventsPaymentConfirmation: boolean
  eventsFormSubmission: boolean
}

export interface SecurityState {
  currentPassword: string
  newPassword: string
  confirmPassword: string
}
