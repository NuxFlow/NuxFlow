// A published page as GET /api/public/pages/:slug sends it — built by assemblePageResponse()
// (server/api/public/pages/[...slug].get.ts), read by PublicContentPage and the homepage.
// Import-free apart from other shared/lib types.
import type { FieldDetail } from './custom-fields'
import type { EpisodeInfo } from './podcast'
import type { PublicProduct } from './product-types'
import type { PublicEventResource } from './event-resources'

/** A video on the page, for VideoObject structured data (server/utils/video-seo.ts). */
export interface PageVideo {
  name: string
  description: string
  thumbnailUrl: string
  embedUrl: string
  /** The video's own page on its platform. */
  watchUrl: string
  /** ISO 8601 with time zone. */
  uploadDate: string
  /** ISO 8601 duration, e.g. PT3M20S. */
  duration?: string
  durationSeconds?: number
}

/** An event's details on its page (EventDetails.vue). A series shows its next date. */
export interface PublicEventInfo {
  startAt: string
  endAt?: string | null
  allDay?: boolean | null
  location?: string | null
  url?: string | null
  timeZone?: string
  rsvp?: boolean
  icsUrl?: string | null
  /** A repeating event's rule, in words. */
  repeats?: string | null
  /** A repeating event's next dates (the first is startAt/endAt), for Event structured data. */
  upcoming?: { startAt: string; endAt?: string | null }[]
  price?: number | null
  currency?: string | null
  /** Postponed or cancelled are shown on the page and in Event JSON-LD. */
  status?: EventStatus
  /** From Admin → Teachers and rooms. */
  teacher?: PublicEventResource | null
  room?: PublicEventResource | null
}

export type EventStatus = 'scheduled' | 'postponed' | 'cancelled'

/** How a status reads on the page and in listings ('' when it's going ahead). */
export const EVENT_STATUS_LABELS: Record<EventStatus, string> = { scheduled: '', postponed: 'Postponed', cancelled: 'Cancelled' }

export interface PageAuthor {
  id?: string
  name: string
  image: string | null
  /** From the author's own profile (/account), for the "About the author" box on posts. */
  bio?: string | null
  website?: string | null
}

/** A neighbouring or related post shown beneath an article. */
export interface PageNavLink {
  title: string
  path: string
  publishedAt?: string | null
  ogImage?: string | null
  /** CSS object-position from the featured image's focal point, null = the middle. */
  ogImagePosition?: string | null
  excerpt?: string | null
}

/** A taxonomy term the page is filed under, with its archive's address. */
export interface PublicTerm {
  taxonomySlug: string
  taxonomyName: string
  isHierarchical: boolean
  termSlug: string
  termName: string
  path: string
}

/**
 * What GET /api/public/pages/:slug answers instead of a 301/302/307/308 when the request
 * carries `x-nuxflow-redirect: json` (PublicContentPage's in-app navigation): a redirect rule
 * on the address, for the page to follow with navigateTo(). Without the header the route
 * answers a real HTTP redirect, as headless clients expect.
 */
export interface PublicPageRedirect {
  redirect: { to: string; statusCode: number }
}

/** The request header that asks for a PublicPageRedirect instead of an HTTP redirect. */
export const PAGE_REDIRECT_HEADER = 'x-nuxflow-redirect'

export interface PublicPage {
  id: string
  title: string
  slug: string
  /** The page's one public address (publicPathForItem()). */
  path?: string
  seoTitle?: string | null
  seoDescription?: string | null
  /** Optional overrides for Open Graph / X social cards (default to seoTitle / seoDescription / ogImage). */
  socialTitle?: string | null
  socialDescription?: string | null
  socialImage?: string | null
  /** /_nuxflow/og/… — a picture of the title, for pages with no image of their own. */
  autoShareImage?: string | null
  /** Optional schema.org @type override (e.g. Article, NewsArticle, AboutPage, HowTo). */
  schemaType?: string | null
  content: unknown
  excerpt?: string | null
  ogImage?: string | null
  /** The featured image's alt text from the media library (null = none written). */
  ogImageAlt?: string | null
  /** The featured image's pixel size from the media library (null = not a library image, or unknown). */
  ogImageWidth?: number | null
  ogImageHeight?: number | null
  /** CSS object-position from the featured image's focal point (featured-image.ts), null = the middle. */
  ogImagePosition?: string | null
  canonicalUrl?: string | null
  metaRobots?: string | null
  /** The effective robots directive; null = index,follow. */
  robots?: string | null
  publishedAt?: string | null
  updatedAt?: string | null
  hasComments?: boolean | null
  /** True when comments are shown for reading but closed to new submissions (e.g. auto-closed after N days). */
  commentsClosed?: boolean | null
  author?: PageAuthor | null
  locale?: string | null
  defaultLocale?: string | null
  type?: { slug: string; name: string } | null
  event?: PublicEventInfo | null
  product?: PublicProduct | null
  /** A podcast episode's audio (Settings → Podcast), played by the site-wide player. */
  episode?: EpisodeInfo | null
  /** The type's custom fields, formatted (Admin → Content types). */
  details?: FieldDetail[]
  availableLocales?: Array<{ locale: string; slug: string; rawSlug?: string }> | null
  alternates?: Array<{ locale: string; path: string }> | null
  terms?: PublicTerm[] | null
  videos?: PageVideo[] | null
  prevPost?: PageNavLink | null
  nextPost?: PageNavLink | null
  relatedPosts?: PageNavLink[] | null
  /** Pre-generated responsive variant URLs (`originalUrl -> { "400": url, ... }`) for images on this page. */
  mediaVariants?: Record<string, Record<string, string>>
}
