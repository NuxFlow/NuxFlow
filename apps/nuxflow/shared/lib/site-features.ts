export const SITE_FEATURES_KEY = 'admin.features'

export const SITE_FEATURE_KEYS = [
  'blog',
  'events',
  'appointments',
  'shop',
  'memberships',
  'audience',
  'chatbot',
  'multilingual',
  'ai',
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
    key: 'audience',
    label: 'Forms, Inbox & Mailing List',
    description: 'Build custom forms, receive email in the team inbox, and grow a subscriber mailing list.',
    icon: 'i-lucide-messages-square',
    category: 'engagement',
    includes: ['Inbox', 'Forms', 'Mailing list'],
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
    key: 'multilingual',
    label: 'Multilingual & Translations',
    description: 'Publish translated versions of pages and posts across multiple languages.',
    icon: 'i-lucide-languages',
    category: 'publishing',
    includes: ['Translations settings'],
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
    key: 'developer',
    label: 'Developer Tools',
    description: 'Manage custom content types, plugins, API keys, webhooks, and the audit log.',
    icon: 'i-lucide-code-2',
    category: 'advanced',
    includes: ['Content types', 'Plugins', 'API keys', 'Webhooks', 'Audit log'],
  },
] as const

export const DEFAULT_SITE_FEATURES: SiteFeatures = {
  blog: true,
  events: true,
  appointments: true,
  shop: true,
  memberships: true,
  audience: true,
  chatbot: true,
  multilingual: true,
  ai: true,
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
      events: false,
      appointments: false,
      shop: false,
      memberships: false,
      audience: false,
      chatbot: false,
      multilingual: false,
      ai: false,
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
      events: false,
      appointments: false,
      shop: false,
      memberships: false,
      audience: true,
      chatbot: false,
      multilingual: false,
      ai: true,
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
      events: true,
      appointments: true,
      shop: false,
      memberships: false,
      audience: true,
      chatbot: true,
      multilingual: false,
      ai: true,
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
