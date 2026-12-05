import { extractMenus } from '@nuxflow/canvas/menu'
import type { PageVideo } from '#shared/lib/public-page-types'
import type { PublicSite, PublicSiteSeo } from '#shared/lib/public-site-types'
/**
 * Pure helpers for public-page SEO: ISO dates, absolute URLs, FAQ extraction from Canvas
 * accordions, and schema.org JSON-LD. Kept free of Vue/Nuxt APIs so they're unit-testable
 * (tests/unit/app-seo.test.ts) and shared by ContentPage.vue, index.vue, and the layout.
 */

export type { PublicSiteSeo }

/**
 * GET /api/public/site as the helpers below take it: every field optional, so they also
 * work (and are tested) with only the parts they use.
 */
export type PublicSiteInfo = Partial<PublicSite>

/**
 * A <link> entry for useHead(). Literal `rel` types per member (not a widened string) so
 * each one matches a member of unhead's Link union — see the note in layouts/default.vue.
 */
export type HeadLink =
  | { rel: 'canonical'; href: string }
  | { rel: 'alternate'; href: string; hreflang?: string; type?: string }

const SQLITE_DATETIME = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/

/** Stored timestamps (SQLite `YYYY-MM-DD HH:MM:SS`, UTC, or ISO) → ISO 8601. */
export function toIsoDate(value: string | null | undefined): string | undefined {
  if (!value) return undefined
  const m = SQLITE_DATETIME.exec(value)
  if (m) return `${m[1]}T${m[2]}Z`
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
}

/**
 * Whether a post's "Updated" date is worth showing: at least a day after it was published.
 * Same-day fixes (and the publish itself, which writes updated_at) don't count.
 */
export function shownUpdatedDate(publishedAt: string | null | undefined, updatedAt: string | null | undefined): string | undefined {
  const published = toIsoDate(publishedAt)
  const updated = toIsoDate(updatedAt)
  if (!published || !updated) return undefined
  return Date.parse(updated) - Date.parse(published) >= 24 * 60 * 60 * 1000 ? updated : undefined
}

/** Makes a site-relative URL absolute against `origin`; absolute and data: URLs pass through (data: → undefined). */
export function absolutize(url: string | null | undefined, origin: string): string | undefined {
  if (!url || url.startsWith('data:')) return undefined
  if (url.startsWith('/') && !url.startsWith('//')) return `${origin.replace(/\/+$/, '')}${url}`
  return url
}

/** The public URL path for a locale variant (the site default locale has no prefix). */
export function localePath(locale: string, sourceSlug: string, defaultLocale: string): string {
  const slugPath = sourceSlug === 'home' ? '' : sourceSlug
  if (locale === defaultLocale) return `/${slugPath}`
  return slugPath ? `/${locale}/${slugPath}` : `/${locale}`
}

/**
 * A page's robots meta with `max-image-preview:large` added, so Google Discover and image
 * results may show the page's pictures large (without it they get a small thumbnail).
 * Noindexed pages are left as they are; null/empty = indexable with the default rules.
 */
export function robotsWithImagePreview(robots: string | null | undefined): string {
  const r = robots?.trim()
  if (!r) return 'max-image-preview:large'
  if (/\bnoindex\b/i.test(r) ||/max-image-preview/i.test(r)) return r
  return `${r}, max-image-preview:large`
}

/** BCP 47 → Open Graph locale (`en` → `en`, `zh-CN` → `zh_CN`). */
export function ogLocale(locale: string | null | undefined): string | undefined {
  return locale ? locale.replace('-', '_') : undefined
}

interface CanvasBlockLike { type?: string; props?: Record<string, unknown>; children?: Record<string, CanvasBlockLike[]> }

/** Question/answer pairs from every Canvas accordion block on a page (nested ones included). */
export function extractFaqItems(content: unknown): { question: string; answer: string }[] {
  const blocks = (content as { type?: string; blocks?: CanvasBlockLike[] } | null)
  if (!blocks || blocks.type !== 'canvas' || !Array.isArray(blocks.blocks)) return []
  const out: { question: string; answer: string }[] = []
  const visit = (list: CanvasBlockLike[]) => {
    for (const b of list) {
      if (b.type === 'canvas-accordion') {
        let items: unknown = b.props?.itemsJson
        if (typeof items === 'string') {
          try {
            items = JSON.parse(items)
          } catch {
            items = []
          }
        }
        if (Array.isArray(items)) {
          for (const it of items as { question?: unknown; answer?: unknown }[]) {
            const q = typeof it.question === 'string' ? it.question.trim() : ''
            const a = typeof it.answer === 'string' ? it.answer.trim() : ''
            if (q && a) out.push({ question: q, answer: a })
          }
        }
      }
      for (const slot of Object.values(b.children ?? {})) visit(slot ?? [])
    }
  }
  visit(blocks.blocks)
  return out
}

export interface JsonLdPage {
  title: string
  description?: string
  url: string
  image?: string
  locale?: string
  publishedAt?: string | null
  updatedAt?: string | null
  author?: { id?: string; name: string; image: string | null; website?: string | null } | null
  type?: { slug: string; name: string } | null
  event?: {
    startAt: string
    endAt?: string | null
    allDay?: boolean | null
    location?: string | null
    url?: string | null
    price?: number | null
    currency?: string | null
    status?: 'scheduled' | 'postponed' | 'cancelled'
    /** Taking bookings (free RSVP or paid places). */
    rsvp?: boolean
    /** A repeating event's next dates — one Event each. */
    upcoming?: { startAt: string; endAt?: string | null }[]
  } | null
  /** A product's variants (the page API's `product`). */
  product?: {
    currency: string
    images?: { url: string }[]
    /** `amount` is the price as a schema.org decimal string, e.g. "12.50". */
    variants: { id: string; sku?: string | null; label: string; priceMinor: number; amount: string; available: boolean; imageUrl?: string | null }[]
    /** Flat delivery rates by destination (absent for downloads, or rates by weight). */
    shippingRates?: { amount: string; countries: string[] }[]
  } | null
  /** Taxonomy terms — hierarchical ones become articleSection (and breadcrumbs), flat ones keywords. */
  terms?: { isHierarchical: boolean; termName: string; path?: string }[]
  /** Optional explicit schema.org @type override chosen in the editor. */
  schemaType?: string | null
  content?: unknown
  isHome?: boolean
  /** The page's public videos as the page API describes them (server/utils/video-seo.ts). */
  videos?: JsonLdVideo[] | null
}

/** What VideoObject structured data needs from a page's video. */
export type JsonLdVideo = Pick<PageVideo, 'name' | 'description' | 'thumbnailUrl' | 'embedUrl' | 'uploadDate' | 'duration'>

export interface JsonLdSite {
  name: string
  base: string
  logoUrl?: string
}

type Json = Record<string, unknown>

/**
 * schema.org graph for a public page:
 * - `event` items → Event (dates, place or online location, organizer)
 * - `post` items → BlogPosting (with author/publisher/dates)
 * - everything else → WebPage
 * - plus a VideoObject per public video, FAQPage when the page has accordion Q&As, and a
 *   BreadcrumbList (Home › [Blog ›] page)
 */
const AVAILABILITY = { yes: 'https://schema.org/InStock', no: 'https://schema.org/OutOfStock' }

/**
 * Product with an Offer, or an AggregateOffer over its variants' prices. Prices are decimal
 * strings in the shop's currency; availability is as of when the page was cached.
 */
function productJsonLd(page: JsonLdPage, product: NonNullable<JsonLdPage['product']>, seller: Json | undefined): Json {
  const images = [page.image, ...(product.images ?? []).map(i => i.url)].filter(Boolean)
  const byPrice = product.variants.slice().sort((a, b) => a.priceMinor - b.priceMinor)
  const anyAvailable = product.variants.some(v => v.available)
  // What posting costs, per destination (Google's merchant listings ask for it).
  const shippingDetails = product.shippingRates?.length
    ? product.shippingRates.map(r => ({
        '@type': 'OfferShippingDetails',
        shippingRate: { '@type': 'MonetaryAmount', value: r.amount, currency: product.currency },
        shippingDestination: r.countries.map(c => ({ '@type': 'DefinedRegion', addressCountry: c })),
      }))
    : undefined
  const offerFor = (v: (typeof product.variants)[number], name?: string): Json => ({
    '@type': 'Offer',
    name,
    sku: v.sku || undefined,
    price: v.amount,
    priceCurrency: product.currency,
    availability: v.available ? AVAILABILITY.yes : AVAILABILITY.no,
    url: page.url,
    seller,
    shippingDetails,
  })
  const offers: Json = product.variants.length === 1
    ? offerFor(byPrice[0]!)
    : {
        '@type': 'AggregateOffer',
        lowPrice: byPrice[0]!.amount,
        highPrice: byPrice.at(-1)!.amount,
        priceCurrency: product.currency,
        offerCount: product.variants.length,
        availability: anyAvailable ? AVAILABILITY.yes : AVAILABILITY.no,
        url: page.url,
        // Each variant as its own offer, with its own stock code and availability.
        offers: product.variants.map(v => offerFor(v, v.label || undefined)),
      }
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: page.title,
    description: page.description || undefined,
    image: images.length ? images : undefined,
    url: page.url,
    sku: product.variants.length === 1 ? product.variants[0]!.sku || undefined : undefined,
    brand: seller ? { '@type': 'Brand', name: seller.name } : undefined,
    offers,
  }
}

const ARTICLE_SCHEMA_TYPES = new Set(['Article', 'BlogPosting', 'NewsArticle', 'HowTo'])
const PAGE_SCHEMA_TYPES = new Set(['WebPage', 'AboutPage', 'ContactPage', 'Service'])

export function buildPageJsonLd(page: JsonLdPage, site: JsonLdSite): Json[] {
  const out: Json[] = []
  const publisher: Json | undefined = site.name
    ? { '@type': 'Organization', name: site.name, url: site.base || undefined, ...(site.logoUrl ? { logo: { '@type': 'ImageObject', url: site.logoUrl } } : {}) }
    : undefined
  // The author's page on this site (and their own website) tell search engines and AI
  // answers who wrote the piece, not just a name.
  const authorWebsite = page.author?.website && /^https?:\/\//i.test(page.author.website) ? page.author.website : undefined
  const author: Json | undefined = page.author
    ? {
        '@type': 'Person',
        name: page.author.name,
        url: page.author.id && site.base ? `${site.base}/author/${encodeURIComponent(page.author.id)}` : undefined,
        sameAs: authorWebsite ? [authorWebsite] : undefined,
      }
    : publisher
  const datePublished = toIsoDate(page.publishedAt)
  const dateModified = toIsoDate(page.updatedAt) ?? datePublished
  const typeSlug = page.type?.slug
  const sections = (page.terms ?? []).filter(t => t.isHierarchical).map(t => t.termName)
  const keywords = (page.terms ?? []).filter(t => !t.isHierarchical).map(t => t.termName)
  const overrideType = page.schemaType?.trim() || null

  if (typeSlug === 'event' && page.event?.startAt && !overrideType) {
    const e = page.event
    const online = Boolean(e.url) && !e.location
    const free = !(e.price && e.price > 0)
    // A paid event's price per place (in the event's currency, whole units like 12.5); a
    // free one taking bookings is a zero-price offer, which Google's event results expect.
    const offers: Json | undefined = !free
      ? { '@type': 'Offer', price: e.price!.toFixed(2), priceCurrency: (e.currency || 'USD').toUpperCase(), url: page.url }
      : e.rsvp
        ? { '@type': 'Offer', price: '0', priceCurrency: (e.currency || 'USD').toUpperCase(), availability: 'https://schema.org/InStock', url: page.url }
        : undefined
    const dates = e.upcoming?.length ? e.upcoming : [{ startAt: e.startAt, endAt: e.endAt }]
    for (const d of dates) out.push({
      '@context': 'https://schema.org',
      '@type': 'Event',
      name: page.title,
      description: page.description || undefined,
      image: page.image,
      url: page.url,
      startDate: e.allDay ? d.startAt.slice(0, 10) : toIsoDate(d.startAt) ?? d.startAt,
      endDate: d.endAt ? (e.allDay ? d.endAt.slice(0, 10) : toIsoDate(d.endAt) ?? d.endAt) : undefined,
      eventStatus: e.status === 'cancelled' ? 'https://schema.org/EventCancelled'
        : e.status === 'postponed' ? 'https://schema.org/EventPostponed'
          : 'https://schema.org/EventScheduled',
      eventAttendanceMode: online
        ? 'https://schema.org/OnlineEventAttendanceMode'
        : e.location && e.url ? 'https://schema.org/MixedEventAttendanceMode' : 'https://schema.org/OfflineEventAttendanceMode',
      location: online
        ? { '@type': 'VirtualLocation', url: e.url }
        : e.location ? { '@type': 'Place', name: e.location, address: e.location } : undefined,
      organizer: publisher,
      isAccessibleForFree: free || undefined,
      offers,
    })
  } else if (typeSlug === 'product' && page.product?.variants.length && !overrideType) {
    out.push(productJsonLd(page, page.product, publisher))
  } else if ((overrideType && ARTICLE_SCHEMA_TYPES.has(overrideType)) || (!overrideType && typeSlug === 'post')) {
    out.push({
      '@context': 'https://schema.org',
      '@type': overrideType && ARTICLE_SCHEMA_TYPES.has(overrideType) ? overrideType : 'BlogPosting',
      headline: page.title,
      description: page.description || undefined,
      image: page.image,
      datePublished,
      dateModified,
      inLanguage: page.locale,
      url: page.url,
      mainEntityOfPage: { '@type': 'WebPage', '@id': page.url },
      articleSection: sections.length ? sections : undefined,
      keywords: keywords.length ? keywords.join(', ') : undefined,
      author,
      publisher,
    })
  } else {
    out.push({
      '@context': 'https://schema.org',
      '@type': overrideType && PAGE_SCHEMA_TYPES.has(overrideType) ? overrideType : 'WebPage',
      name: page.title,
      description: page.description || undefined,
      url: page.url,
      inLanguage: page.locale,
      primaryImageOfPage: page.image ? { '@type': 'ImageObject', url: page.image } : undefined,
      datePublished,
      dateModified,
      isPartOf: site.base ? { '@type': 'WebSite', url: site.base, name: site.name } : undefined,
    })
  }

  // One VideoObject per video, so Google can show the page in video results. Google needs
  // name, description, thumbnail and upload date — the page API only lists videos that have them.
  for (const v of page.videos ?? []) {
    out.push({
      '@context': 'https://schema.org',
      '@type': 'VideoObject',
      name: v.name,
      description: v.description,
      thumbnailUrl: [v.thumbnailUrl],
      uploadDate: v.uploadDate,
      duration: v.duration,
      embedUrl: v.embedUrl,
      publisher,
    })
  }

  // A café's or restaurant's Menu blocks (@nuxflow/canvas/menu).
  for (const menu of extractMenus(page.content)) out.push({ '@context': 'https://schema.org', ...menu })

  const faq = extractFaqItems(page.content)
  if (faq.length > 0) {
    out.push({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: faq.map(f => ({ '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } })),
    })
  }

  if (!page.isHome && site.base) {
    const crumbs: Json[] = [{ '@type': 'ListItem', position: 1, name: site.name || 'Home', item: `${site.base}/` }]
    if (typeSlug === 'post') crumbs.push({ '@type': 'ListItem', position: crumbs.length + 1, name: 'Blog', item: `${site.base}/blog` })
    const primaryTerm = (page.terms ?? []).find(t => t.isHierarchical && t.path)
    if (primaryTerm?.path) {
      crumbs.push({ '@type': 'ListItem', position: crumbs.length + 1, name: primaryTerm.termName, item: `${site.base}${primaryTerm.path}` })
    }
    crumbs.push({ '@type': 'ListItem', position: crumbs.length + 1, name: page.title, item: page.url })
    out.push({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: crumbs })
  }

  return out.map(stripUndefined)
}

/** Drops undefined values so the emitted JSON-LD has no `"key": null` noise. */
function stripUndefined(obj: Json): Json {
  return JSON.parse(JSON.stringify(obj)) as Json
}
