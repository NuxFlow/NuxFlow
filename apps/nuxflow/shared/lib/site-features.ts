export const SITE_FEATURES_KEY = 'admin.features'

export const SITE_FEATURE_KEYS = [
  'blog',
  'multilingual',
  'forms',
  'inbox',
  'mailing_list',
  'chatbot',
  'events',
  'appointments',
  'shop',
  'memberships',
  'ai',
  'plugins',
  'developer',
] as const

export type SiteFeatureKey = (typeof SITE_FEATURE_KEYS)[number]
export type SiteFeatures = Record<SiteFeatureKey, boolean>

export interface SiteFeatureDefinition {
  key: SiteFeatureKey
  label: string
  description: string
  icon: string
  category: 'publishing' | 'commerce' | 'engagement' | 'advanced'
  includes: string[]
}

export const SITE_FEATURE_DEFINITIONS: readonly SiteFeatureDefinition[] = [
  {
    key: 'blog',
    label: 'Blog & Podcast',
    description: 'Publish articles, organise posts with categories and tags, moderate comments, and run a podcast feed.',
    icon: 'i-lucide-newspaper',
    category: 'publishing',
    includes: ['Posts', 'Categories & tags', 'Comments', 'Podcast settings'],
  },
  {
    key: 'multilingual',
    label: 'Multilingual & Translations',
    description: 'Publish translated versions of pages and posts across multiple languages.',
    icon: 'i-lucide-languages',
    category: 'publishing',
    includes: ['Translations settings'],
  },
  {
    key: 'forms',
    label: 'Forms',
    description: 'Build custom multi-step and conditional forms and review visitor submissions.',
    icon: 'i-lucide-list-checks',
    category: 'engagement',
    includes: ['Forms'],
  },
  {
    key: 'inbox',
    label: 'Team Inbox',
    description: 'Receive inbound email at site addresses, reply from the dashboard, and post by email.',
    icon: 'i-lucide-inbox',
    category: 'engagement',
    includes: ['Inbox', 'Inbox addresses'],
  },
  {
    key: 'mailing_list',
    label: 'Mailing List',
    description: 'Collect newsletter subscribers and manage your site mailing list.',
    icon: 'i-lucide-mail-plus',
    category: 'engagement',
    includes: ['Mailing list'],
  },
  {
    key: 'chatbot',
    label: 'Site Chatbot',
    description: 'Add an AI-powered chat widget trained on your pages, opening hours, and FAQs.',
    icon: 'i-lucide-bot-message-square',
    category: 'engagement',
    includes: ['Chatbot'],
  },
  {
    key: 'events',
    label: 'Events & Bookings',
    description: 'Schedule classes or events, manage attendee bookings, view the content calendar, and sell class passes.',
    icon: 'i-lucide-calendar-check',
    category: 'commerce',
    includes: ['Events', 'Bookings', 'Calendar', 'Class passes'],
  },
  {
    key: 'appointments',
    label: 'Appointments',
    description: 'Let visitors book 1-on-1 appointments with availability rules and intake forms.',
    icon: 'i-lucide-calendar-clock',
    category: 'commerce',
    includes: ['Appointments', 'Appointment settings'],
  },
  {
    key: 'shop',
    label: 'Shop & Orders',
    description: 'Sell physical or digital products with Stripe checkout, shipping, and order fulfilment.',
    icon: 'i-lucide-store',
    category: 'commerce',
    includes: ['Shop', 'Products', 'Orders'],
  },
  {
    key: 'memberships',
    label: 'Memberships',
    description: 'Create paid or free member tiers and gate pages or posts to subscribers.',
    icon: 'i-lucide-badge-check',
    category: 'commerce',
    includes: ['Memberships'],
  },
  {
    key: 'ai',
    label: 'AI Assistant & Generator',
    description: 'Draft pages with AI and use the Ask AI helper in the admin header.',
    icon: 'i-lucide-sparkles',
    category: 'advanced',
    includes: ['Generate with AI', 'Ask AI helper', 'AI settings'],
  },
  {
    key: 'plugins',
    label: 'Plugins',
    description: 'Install and run custom Worker plugins on your site.',
    icon: 'i-lucide-puzzle',
    category: 'advanced',
    includes: ['Plugins'],
  },
  {
    key: 'developer',
    label: 'Developer Tools',
    description: 'Manage custom content types, API keys, webhooks, and the audit log.',
    icon: 'i-lucide-code-2',
    category: 'advanced',
    includes: ['Content types', 'API keys', 'Webhooks', 'Audit log'],
  },
] as const

export const DEFAULT_SITE_FEATURES: SiteFeatures = {
  blog: true,
  multilingual: true,
  forms: true,
  inbox: true,
  mailing_list: true,
  chatbot: true,
  events: true,
  appointments: true,
  shop: true,
  memberships: true,
  ai: true,
  plugins: true,
  developer: true,
}

export interface SiteFeaturePreset {
  id: string
  label: string
  description: string
  icon: string
  features: SiteFeatures
}

export const SITE_FEATURE_PRESETS: readonly SiteFeaturePreset[] = [
  {
    id: 'minimal',
    label: 'Minimal site',
    description: 'Pages, media, themes, navigation, and SEO only.',
    icon: 'i-lucide-feather',
    features: {
      blog: false,
      multilingual: false,
      forms: false,
      inbox: false,
      mailing_list: false,
      chatbot: false,
      events: false,
      appointments: false,
      shop: false,
      memberships: false,
      ai: false,
      plugins: false,
      developer: false,
    },
  },
  {
    id: 'blog',
    label: 'Blog & newsletter',
    description: 'Publishing, comments, forms, mailing list, and AI writing.',
    icon: 'i-lucide-newspaper',
    features: {
      blog: true,
      multilingual: false,
      forms: true,
      inbox: false,
      mailing_list: true,
      chatbot: false,
      events: false,
      appointments: false,
      shop: false,
      memberships: false,
      ai: true,
      plugins: false,
      developer: false,
    },
  },
  {
    id: 'business',
    label: 'Business & bookings',
    description: 'Events, 1-on-1 appointments, forms, inbox, and chatbot.',
    icon: 'i-lucide-briefcase',
    features: {
      blog: true,
      multilingual: false,
      forms: true,
      inbox: true,
      mailing_list: false,
      chatbot: true,
      events: true,
      appointments: true,
      shop: false,
      memberships: false,
      ai: true,
      plugins: false,
      developer: false,
    },
  },
  {
    id: 'full',
    label: 'Full suite',
    description: 'Show every NuxFlow module and developer tool.',
    icon: 'i-lucide-layers',
    features: { ...DEFAULT_SITE_FEATURES },
  },
]

/**
 * Parses a raw `admin.features` setting value leniently. Any missing or invalid key
 * falls back to its default (`true`), so existing sites keep every feature visible
 * until an admin explicitly turns modules off.
 */
export function parseSiteFeatures(raw: unknown): SiteFeatures {
  const result: SiteFeatures = { ...DEFAULT_SITE_FEATURES }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result
  const obj = raw as Record<string, unknown>
  for (const key of SITE_FEATURE_KEYS) {
    if (typeof obj[key] === 'boolean') result[key] = obj[key]
  }
  return result
}

/**
 * Parses `hosting_plans.allowed_features`. `null` or `undefined` means all modules are
 * allowed (unlimited / legacy plan). When an explicit map is provided, missing or invalid
 * keys default to `false` (opt-in per plan).
 */
export function parsePlanAllowedFeatures(raw: unknown): SiteFeatures | null {
  if (raw == null) return null
  const result = Object.fromEntries(SITE_FEATURE_KEYS.map(k => [k, false])) as SiteFeatures
  if (typeof raw !== 'object' || Array.isArray(raw)) return result
  const obj = raw as Record<string, unknown>
  for (const key of SITE_FEATURE_KEYS) {
    if (obj[key] === true) result[key] = true
  }
  return result
}

/**
 * Intersects a site's `admin.features` toggles with its hosting plan's allowed modules.
 * When `planFeatures` is `null` (no plan or unlimited), all site toggles pass through.
 */
export function intersectSiteFeatures(siteFeatures: SiteFeatures, planFeatures: SiteFeatures | null): SiteFeatures {
  if (planFeatures === null) return { ...siteFeatures }
  const result = {} as SiteFeatures
  for (const key of SITE_FEATURE_KEYS) {
    result[key] = Boolean(siteFeatures[key] && planFeatures[key])
  }
  return result
}
