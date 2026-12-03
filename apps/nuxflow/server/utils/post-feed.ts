import { getQuery } from 'h3'
import type { H3Event } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import { getFeedSite, getPublishedPostsForFeed } from '@nuxflow/db/queries'
import { parseStoredDate } from '@nuxflow/canvas/events'
import { useReplicaDb } from './db'
import { getSeoSettings, siteBaseUrl, withPublicPaths } from './seo'
import { renderTipTap } from '../../shared/lib/render-tiptap'
import { absoluteUrl, absolutizeHtmlUrls } from './media-url'
import { resolvePublicTermFilter, termArchivePath, termAtomFeedPath, termFeedPath } from './taxonomy'
import { requireSiteId } from './site-context'
import { notFound } from './response'

// What /feed.xml (RSS) and /atom.xml share: which posts, the site's details and each post's
// absolute URL and body. Every value here is plain text; each route escapes for its format.

export interface PostFeedEntry {
  title: string
  /** Absolute URL of the post. */
  url: string
  excerpt: string | null
  /** Rendered body with absolute media URLs; empty for Canvas pages or summaries-only feeds. */
  html: string
  /** Absolute share-image URL, if any. */
  image: string | null
  authorName: string | null
  published: Date
  updated: Date
}

export interface PostFeed {
  /** The site's address, no trailing slash. */
  baseUrl: string
  /** Site name, plus the term's name for a per-term feed. */
  title: string
  /** The site's home page, or the term's archive page. */
  link: string
  /** This feed's own RSS and Atom addresses. */
  rssUrl: string
  atomUrl: string
  language: string
  /** Absolute URL of the site's default share image, if any. */
  image: string | null
  /** Newest change among the posts (now, when there are none). */
  updated: Date
  entries: PostFeedEntry[]
}

/**
 * Loads a site's post feed. `?taxonomy=category&term=news` → a per-term feed (sub-terms
 * included), linked from that term's archive page. An unknown term is a 404 rather than the
 * whole-site feed, so a subscriber never silently gets posts they didn't ask for.
 */
export async function loadPostFeed(event: H3Event): Promise<PostFeed> {
  // Anonymous, read-only, edge-cached — safe to read from a D1 read replica when one is
  // enabled (see the "D1 read replication" note on useReplicaDb in server/utils/db.ts).
  const db = useReplicaDb(event)
  const siteId = requireSiteId(event)

  const query = getQuery(event)
  const taxonomySlug = typeof query.taxonomy === 'string' ? query.taxonomy : ''
  const termSlug = typeof query.term === 'string' ? query.term : ''
  const termFilter = taxonomySlug && termSlug ? await resolvePublicTermFilter(db, siteId, taxonomySlug, termSlug) : null
  if ((taxonomySlug || termSlug) && !termFilter) throw notFound('Feed not found')

  const [site, seo] = await Promise.all([
    getFeedSite(db, siteId),
    getSeoSettings(db, siteId),
  ])
  const posts = await getPublishedPostsForFeed(db, siteId, seo.feedLimit, termFilter?.termIds)

  // The canonical host when one is set (Admin → SEO), like the sitemap and page canonicals.
  const baseUrl = siteBaseUrl(seo, site?.domain, String(useRuntimeConfig().public.siteUrl ?? ''))
  const siteName = site?.name ?? 'NuxFlow'

  const entries = (await withPublicPaths(db, siteId, posts)).map((p): PostFeedEntry => {
    const contentObj = p.content as Record<string, unknown> | null
    const isCanvas = contentObj?.type === 'canvas'
    const updated = parseStoredDate(p.updatedAt) ?? new Date()
    return {
      title: p.title,
      url: `${baseUrl}${p.path}`,
      excerpt: p.excerpt ?? null,
      // Worker-served media (/_nuxflow/media/...) is site-relative; feed readers need absolute URLs.
      html: !seo.feedSummariesOnly && !isCanvas && contentObj ? absolutizeHtmlUrls(renderTipTap(contentObj), baseUrl) : '',
      image: p.ogImage ? absoluteUrl(p.ogImage, baseUrl) : null,
      authorName: p.authorName ?? null,
      published: parseStoredDate(p.publishedAt) ?? updated,
      updated,
    }
  })

  return {
    baseUrl,
    title: termFilter ? `${siteName} — ${termFilter.term.name}` : siteName,
    link: termFilter ? `${baseUrl}${termArchivePath(taxonomySlug, termSlug)}` : baseUrl,
    rssUrl: termFilter ? `${baseUrl}${termFeedPath(taxonomySlug, termSlug)}` : `${baseUrl}/feed.xml`,
    atomUrl: termFilter ? `${baseUrl}${termAtomFeedPath(taxonomySlug, termSlug)}` : `${baseUrl}/atom.xml`,
    language: site?.locale || 'en',
    image: seo.ogImage ? absoluteUrl(seo.ogImage, baseUrl) : null,
    updated: entries[0]?.updated ?? new Date(),
    entries,
  }
}
