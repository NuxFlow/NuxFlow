// What GET /api/public/site sends: the site's public settings, read by the layout, the
// header, SEO tags, forms (Turnstile) and more. Built by buildPayload() in
// server/api/public/site.get.ts, which is declared to return this, so the two can't drift.
// Edge-cached for every visitor, so nothing private ever belongs here.
import type { BusinessInfo } from '@nuxflow/canvas/business'
import type { PublicSignupSettings } from './signup-prompt'
import type { PublicChatbotSettings } from './chatbot'
import type { PublicCookieBanner } from './cookie-banner'
import type { FooterMode } from './footer-mode'
import type { SiteTranslations } from './site-translations'

/** Site-wide SEO defaults (Admin → SEO). */
export interface PublicSiteSeo {
  title: string
  description: string
  /** An absolute URL, or '' when none is set. */
  ogImage: string
  /** The default share image's size and alt text from the media library; null when unknown. */
  ogImageWidth: number | null
  ogImageHeight: number | null
  ogImageAlt: string | null
  twitterHandle: string
  socialProfiles: string[]
  verification: { google: string; bing: string; yandex: string; pinterest: string }
  noindex: boolean
  noindexTaxonomies: boolean
  /** Archives listing fewer items than this are noindexed; 0 = off. */
  thinTermMinItems: number
  markdownEnabled: boolean
}

export interface PublicSite {
  name: string
  tagline: string | null
  domain: string
  locale: string
  timezone: string
  /** Optional custom heading for /blog (defaults to localized "Blog"). */
  blogTitle: string | null
  /** Number of posts per page on /blog (1–50, default 10). */
  postsPerPage: number
  /** Site-wide preferred date style for public displays. */
  dateFormat: 'short' | 'medium' | 'long' | 'iso'
  /** First day of the week for calendars (0 = Sunday, 1 = Monday). */
  weekStartsOn: 0 | 1
  /** The address the site is reached at, for absolute links and canonicals. */
  canonicalBase: string
  showHeader: boolean
  showColorToggle: boolean
  showSearch: boolean
  showStickyHeader: boolean
  alwaysHamburgerMenu?: boolean
  /** Settings → Appearance → Posts: "5 min read" on posts, "On this page" on long pages, "Listen" button, share buttons. */
  showReadingTime: boolean
  /** "Updated <date>" on posts edited a day or more after publishing. */
  showUpdatedDate: boolean
  showToc: boolean
  showListen: boolean
  showShareButtons: boolean
  /** Settings → General: whether visitors can self-register (shows Sign in link in header). */
  allowPublicRegistration: boolean
  logoSize: string
  logoUrl: string | null
  logoDarkUrl: string | null
  logoAlt: string | null
  faviconUrl: string | null
  footerText: string | null
  showFooterSocial: boolean
  /** Where the built-in footer shows: every page, only pages without a Footer block, or nowhere. */
  footerMode: FooterMode
  /** Empty when Turnstile isn't set up: forms then skip the challenge. */
  turnstileSiteKey: string | null
  /** VAPID public key for browser push notifications, or null when unconfigured. */
  vapidPublicKey: string | null
  /** A dynamic plugin's block that replaces the built-in header or footer (Admin → Themes). */
  headerBlockId: string | null
  footerBlockId: string | null
  imageTransformsEnabled: boolean
  /** Some active plugin has client code, so dynamic-plugins.client.ts loads them. */
  hasPlugins: boolean
  /** Visitor analytics are recorded, so the browser sends its page-view beacon. */
  pageViews: boolean
  /** Every locale the site has content in, the default one included. */
  locales: string[]
  /** The site's taxonomies: /{slug} renders that taxonomy's overview page. */
  taxonomies: { slug: string; name: string }[]
  /** Settings → Business (address, phone, opening hours), when any is set. */
  business: BusinessInfo | null
  /** Settings → Podcast, when it's on. */
  podcast: { title: string; feedUrl: string; contentType: string } | null
  /** Mailing-list signup texts for the popup and the Signup box block. */
  signup: PublicSignupSettings
  /** The website chatbot's bubble; null while it's off or not in the plan. */
  chatbot: PublicChatbotSettings | null
  /** Settings → Cookies: when the cookie banner shows, and its wording. */
  cookieBanner: PublicCookieBanner
  /** The shop, when it's on (Admin → Shop). */
  shop: { currency: string; pricesIncludeTax: boolean } | null
  seo: PublicSiteSeo
  /** Per-locale translations for site name, tagline, SEO defaults, taxonomies, and terms. */
  translations?: SiteTranslations
  /** True while the site is in maintenance mode (only signed-in team members reach the app). */
  maintenanceMode?: boolean
}
