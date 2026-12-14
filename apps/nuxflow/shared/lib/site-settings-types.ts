// What GET /api/v1/settings sends to Admin → Settings and the other admin pages that read
// settings (SEO, Themes, Business, Podcast, Appointments). Built in
// server/api/v1/settings/index.get.ts, which is checked against this. Import-free.

export interface SiteSettingsResponse {
  site: {
    id: string
    name: string
    domain: string
    locale: string
    timezone: string
    status: 'active' | 'maintenance' | 'suspended'
    isPrimary: boolean
  }
  /**
   * Every stored setting by key (`seo.title`, `theme.primary_color`…). Deliberately a loose
   * map: settings are free-form key-value pairs. Passwords and API keys come back masked.
   */
  settings: Record<string, unknown>
  /** Whether Ollama may be chosen (never for customer sites on a hosting platform). */
  ollamaAvailable: boolean
  /**
   * Set only for a customer site on a hosting platform, where Workers AI runs on the
   * platform's account and is limited by the site's plan (ai-allowance.ts). `included` is
   * false when the site has no plan, so only its own key works.
   */
  hostedAi: { included: boolean } | null
  /** Whether the site's plan includes Cloudflare Image Transformations. */
  imageTransformationsAvailable: boolean
  /** What the Email tab shows while nothing is saved. */
  emailDefaults: {
    provider: string
    fromAddress: { cloudflare: string; other: string }
  }
  /** Site's AI usage so far this calendar month (UTC), shown on Settings → AI. */
  aiUsage: {
    monthCalls: number
    monthCredits: number
    monthVisitorCredits: number
    monthChatCredits: number
  }
  /**
   * A customer site on a hosting platform: `active` = the platform's Turnstile protects its
   * forms, `own-domain` = it would, but not on the site's own domain. Null otherwise.
   */
  hostTurnstile: 'active' | 'own-domain' | null
}
