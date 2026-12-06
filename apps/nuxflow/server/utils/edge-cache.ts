import { getRequestURL } from 'h3'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { contentItems, sites } from '@nuxflow/db/schema'
import { publicPathForItem } from './seo'
import { useDb } from './db'
import { getCloudflareContext, getExecutionContext } from './cf-env'
import { isPageCachePath, pageCacheKeysForUrl } from './page-cache'
import { bumpCacheVersion, cacheMaxAgeFor, currentCacheVersion, versionedCacheUrl } from './cache-version'

// `dom` and `webworker` (both in this project's tsconfig lib list) each declare their own
// standard CacheStorage — neither has `.default`, which is a Cloudflare-specific extension
// not in that spec — and that declaration shadows the real one generated into
// worker-configuration.d.ts. Same class of DOM/workerd global-type collision documented for
// Response.json() elsewhere in this codebase; worked around the same way, with an explicit
// cast through a narrow local type covering only what's used here.
export interface EdgeCache {
  match(request: RequestInfo | URL): Promise<Response | undefined>
  put(request: RequestInfo | URL, response: Response): Promise<void>
  delete(request: RequestInfo | URL): Promise<boolean>
}

/** This data centre's `caches.default` — the one place that needs the cast above. */
export function getEdgeCache(): EdgeCache {
  return (caches as unknown as { default: EdgeCache }).default
}

/**
 * Cloudflare's Workers Cache API (`caches.default`) — a real cross-isolate,
 * cross-request edge cache, unlike an isolate-memory Map.
 *
 * The cache key is built from *this event's own* resolved URL (`getRequestURL(event)`),
 * not from `event.context.cloudflare.request` directly. That distinction matters: Nitro's
 * `cloudflare-module` preset populates `.cloudflare` once per top-level Worker invocation,
 * and nested/internal dispatches (e.g. a page component's own server-side fetch of one of
 * its own API routes during SSR) inherit that same context rather than getting a fresh
 * one — so `cf.request` still points at the *outer* page's URL, not the nested endpoint's.
 * Reusing it verbatim as the cache key made every distinct internal fetch issued while
 * rendering one outer page collide on a single shared key, each one liable to read back
 * whatever unrelated response another of them had most recently written. Deriving the key
 * from `getRequestURL(event)` instead keys correctly off the route actually being served,
 * whether reached externally or via internal dispatch.
 *
 * TTL-only, no explicit invalidation on write: the cached response's own Cache-Control
 * governs how long the edge holds it, matching the same staleness window callers of
 * these routes are already told to expect via their own Cache-Control header. Cache API
 * has no cross-colo replication, so this reduces D1 load on a hot colo/isolate rather
 * than guaranteeing a single global cache.
 *
 * Falls back to computing directly wherever the Cloudflare runtime context isn't present
 * (unit/integration tests, or any non-Workers environment) — `event.context.cloudflare`
 * is only populated by the `cloudflare-module` Nitro preset.
 *
 * Only a successful compute() result is ever cached — a thrown error (e.g. a 404) is
 * never written to the edge cache.
 *
 * A caching layer must never be able to break the request it's optimizing: every Cache
 * API interaction below is wrapped so a read failure falls through to compute() and a
 * write failure is swallowed after logging — compute()'s result is always what gets
 * returned either way.
 */
export async function withEdgeCache<T>(
  event: H3Event,
  maxAgeSeconds: number,
  compute: () => Promise<T>,
): Promise<T> {
  return withEdgeCacheKey(event, getRequestURL(event).toString(), maxAgeSeconds, compute)
}

/**
 * Same as withEdgeCache, but under an explicit cache-key URL instead of the request's own.
 * For a response that shares its URL with a *different* representation — the Markdown
 * alternate served on `Accept: text/markdown` for a page URL whose HTML already lives in
 * the page cache — so the two can never read back each other's entry.
 */
export async function withEdgeCacheKey<T>(
  event: H3Event,
  cacheUrl: string,
  maxAgeSeconds: number,
  compute: () => Promise<T>,
): Promise<T> {
  const cf = getCloudflareContext(event)
  if (!cf?.request) return compute()

  // The site's cache version (cache-version.ts) is part of the key, read once before
  // compute() so a result computed before an edit is never stored under the new version.
  const version = await currentCacheVersion(event)
  const cacheKey = new Request(versionedCacheUrl(cacheUrl, version), { method: 'GET' })
  const cache = getEdgeCache()

  try {
    const cached = await cache.match(cacheKey)
    if (cached) return await (cached.json() as Promise<T>)
  } catch (err) {
    console.error('[edge-cache] read failed, falling back to compute()', err)
  }

  const data = await compute()

  try {
    const response = new Response(JSON.stringify(data), {
      headers: {
        'Content-Type': 'application/json',
        // Briefly, just after a cache clear (cache-version.ts, CACHE_SETTLE_MS).
        'Cache-Control': `public, max-age=${cacheMaxAgeFor(version, maxAgeSeconds)}`,
      },
    })
    const put = cache.put(cacheKey, response).catch(err => console.error('[edge-cache] write failed', err))
    const execCtx = getExecutionContext(event)
    if (execCtx) {
      execCtx.waitUntil(put)
    } else {
      await put
    }
  } catch (err) {
    console.error('[edge-cache] write failed', err)
  }

  return data
}

/**
 * Purge-on-write, called by mutation routes after a successful write so visitors see the
 * change on their next request rather than up to an hour later — the TTL in
 * `withEdgeCache` is a ceiling on staleness, not the only way it clears.
 *
 * Starts a new cache version for the site (cache-version.ts): every cached page, JSON
 * response and feed of the site becomes unreachable in every location within about a
 * minute. The named `paths` (site-relative, e.g. `/api/public/pages/about`) are also
 * deleted right away in this location, under the version just replaced, so an editor who
 * opens the page they just saved sees the change immediately. Without a KV binding there's
 * no version to bump and those local deletes are the whole purge (the old behaviour).
 *
 * `event.context.cloudflare.request` gates this the same way `withEdgeCache` does — a
 * no-op wherever the Cloudflare runtime context isn't present (unit/integration tests, or
 * any non-Workers environment). Failures are logged, never thrown — a cache purge failing
 * must not fail the mutation that triggered it.
 */
export async function purgeEdgeCache(event: H3Event, paths: string[]): Promise<void> {
  const cf = getCloudflareContext(event)
  if (!cf?.request) return

  const replaced = await currentCacheVersion(event)
  const siteId = event.context.siteId
  if (siteId) await bumpCacheVersion(event, siteId)
  await deleteLocally(event, paths, replaced)
}

// Deletes `paths` from this location's cache under `version`. Bounded by the Cache API's
// 1,000 calls per request — fine for the handful of paths one edit touches, which is why
// clearing a whole site goes through the version bump instead.
async function deleteLocally(event: H3Event, paths: string[], version: string): Promise<void> {
  if (paths.length === 0) return
  const cache = getEdgeCache()
  const origin = getRequestURL(event).origin

  await Promise.all(paths.map(async (path) => {
    try {
      const url = `${origin}${path}`
      // A rendered page is cached once per variant (page-cache.ts) — never under its plain
      // URL — so it's those keys that need deleting.
      const keys = isPageCachePath(new URL(url).pathname)
        ? pageCacheKeysForUrl(url, version)
        : [new Request(versionedCacheUrl(url, version), { method: 'GET' })]
      await Promise.all(keys.map(key => cache.delete(key)))
    } catch (err) {
      console.error('[edge-cache] purge failed for', path, err)
    }
  }))
}

// Site-wide views that could include any given content item — cheap to always purge on
// any content write rather than working out which of them actually changed. Paginated
// variants (e.g. `/api/public/posts?page=2`) keep their own short TTL and aren't purged
// individually; only the unparameterized first-page URL is cached under an exact match.
// Includes both the JSON data view and (now that server/plugins/page-cache.ts caches full
// rendered pages too) the actual page(s) built from it — `/blog` didn't need an entry here
// before that existed, since nothing cached its rendered HTML at all.
const GLOBAL_CONTENT_CACHE_PATHS = [
  '/api/public/posts',
  '/blog',
  '/sitemap.xml',
  '/sitemap-images.xml',
  '/sitemap-video.xml',
  '/feed.xml',
  '/podcast.xml',
  '/products.xml',
  '/atom.xml',
  '/llms.txt',
  '/llms-full.txt',
]

// Views derived from site settings rather than from content — only purged by
// purgeAllPublicPages() (every settings save), not on every content write.
const SETTINGS_CACHE_PATHS = [
  '/robots.txt',
  '/indexnow-key.txt',
]

/** Edge-cache key for a page's Markdown alternate (see middleware/06.markdown.ts). */
export function markdownCachePath(pagePath: string): string {
  return `/_nuxflow/md${pagePath === '/' ? '/index' : pagePath}`
}

// The homepage is a special case: its content item has slug 'home', but it's actually
// served (and, now, page-cached) at the site root, not at /home — see app/pages/index.vue,
// which hardcodes fetching '/api/public/pages/home' regardless of the requested path.
function pagePathForSlug(slug: string): string {
  return slug === 'home' ? '/' : `/${slug}`
}

/**
 * Purges the edge cache for a content item's own page(s) plus every site-wide
 * view that could list it (blog index, sitemaps, feeds, llms.txt) and any
 * taxonomy archive pages it's currently tagged under. Call after any create/
 * update/delete of a content item.
 */
export async function purgeContentCache(
  event: H3Event,
  opts: {
    /**
     * Whether the item is, or was before this change, published. A draft that never went
     * live isn't in any public page, feed or listing, so there's nothing to clear — and
     * skipping it matters: the editor autosaves every 10 seconds, and each purge resets
     * the whole site's cache. Defaults to true.
     */
    published?: boolean
    slugs: string[]
    taxonomyTerms?: { taxonomySlug: string; termSlug: string }[]
    /** Additional public page paths (e.g. a translation's `/es/about`) to purge. */
    extraPaths?: string[]
  },
): Promise<void> {
  if (opts.published === false) return
  const uniqueSlugs = [...new Set(opts.slugs.filter(Boolean)).values()]
  const jsonPaths = uniqueSlugs.map(slug => `/api/public/pages/${slug}`)
  const pagePaths = [...uniqueSlugs.map(pagePathForSlug), ...(opts.extraPaths ?? [])]
  const markdownPaths = pagePaths.map(markdownCachePath)

  const taxonomyJsonPaths = (opts.taxonomyTerms ?? [])
    .map(t => `/api/public/taxonomy/${t.taxonomySlug}/${t.termSlug}`)
  const taxonomyPagePaths = (opts.taxonomyTerms ?? [])
    .flatMap(t => [
      `/${t.taxonomySlug}/${t.termSlug}`,
      `/feed.xml?taxonomy=${encodeURIComponent(t.taxonomySlug)}&term=${encodeURIComponent(t.termSlug)}`,
    ])
  // The taxonomy overview page (/{taxonomy}) shows per-term counts.
  const taxonomySlugs = [...new Set((opts.taxonomyTerms ?? []).map(t => t.taxonomySlug))]
  taxonomyPagePaths.push(...taxonomySlugs.flatMap(s => [`/${s}`, `/api/public/taxonomy/${s}`]))

  await purgeEdgeCache(event, [
    ...jsonPaths, ...pagePaths, ...markdownPaths,
    ...GLOBAL_CONTENT_CACHE_PATHS,
    ...taxonomyJsonPaths, ...taxonomyPagePaths,
  ])
}

/**
 * Purges every published/public page's cached HTML for a site, plus the site-wide views.
 *
 * Page-level caching (server/plugins/page-cache.ts) caches the FULL rendered document —
 * header, footer, and every other piece of shared site chrome included — not just a
 * content item's own data the way the JSON layer does. That means a change to something
 * that renders on *every* page (site name/appearance settings, or a menu assigned to the
 * header/footer location) can't be purged by naming a handful of known paths the way
 * purgeContentCache does for a single content item's own change; every currently-cached
 * page needs invalidating, since every one of them has that same stale chrome baked in.
 *
 * Done by starting a new cache version for the site (cache-version.ts) — one KV write that
 * makes every cached entry of the site unreachable in every location within about a
 * minute. Cloudflare's Cache API has no bulk/prefix purge, and deleting one URL at a time
 * only reached this location and stopped partway past ~250 pages (1,000 Cache API calls
 * per request); that enumeration below is now only the fallback for a deployment without
 * a KV binding. Call sites should route this through `waitUntil` rather than awaiting it
 * inline: it's only triggered by relatively rare admin actions (saving appearance
 * settings, editing a header/footer menu), and there's no reason to make the admin's save
 * wait on it.
 *
 * Must purge BOTH cache layers per slug, same as purgeContentCache() above — the
 * page-cache.ts HTML cache this function was originally written for is what a visitor's
 * browser actually hits, but that page's own SSR render turns around and fetches
 * `/api/public/pages/{slug}` (withEdgeCache, 1h TTL), which is a *separate* Cache API
 * entry this function used to leave untouched. Missing it meant a fresh, correctly-
 * uncached HTML render could still serve up to an hour of stale content underneath —
 * confirmed live: a theme reimport's demo-import.post.ts call to this function busted
 * the HTML cache (no page-cache HIT on the next request) but the homepage kept rendering
 * the pre-reimport content for the full hour because the JSON it's built from was still
 * the old cached copy.
 */
export async function purgeAllPublicPages(event: H3Event, siteId: string): Promise<void> {
  const cf = getCloudflareContext(event)
  if (!cf?.request) return

  const replaced = await currentCacheVersion(event)
  if (await bumpCacheVersion(event, siteId)) return

  const db = useDb(event)
  const rows = await db.query.contentItems.findMany({
    where: and(
      eq(contentItems.siteId, siteId),
      eq(contentItems.status, 'published'),
      eq(contentItems.visibility, 'public'),
    ),
    columns: { id: true, slug: true, locale: true, sourceItemId: true },
  })
  const site = await db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { locale: true } })
  const defaultLocale = site?.locale || 'en'
  const slugById = new Map(rows.map(r => [r.id, r.slug]))

  // Translations are served (and page-cached) at /{locale}/{source slug}, not at their
  // stored slug — purge both, plus the locale-prefixed JSON URL the page fetches.
  const translated = rows
    .filter(r => r.sourceItemId && slugById.has(r.sourceItemId))
    .map(r => publicPathForItem({ slug: r.slug, locale: r.locale, sourceSlug: slugById.get(r.sourceItemId!) }, defaultLocale))
  const pagePaths = [...rows.map(r => pagePathForSlug(r.slug)), ...translated]
  const jsonPaths = [
    ...rows.map(r => `/api/public/pages/${r.slug}`),
    ...translated.map(p => `/api/public/pages${p}`),
  ]
  const markdownPaths = ['/', ...pagePaths].map(markdownCachePath)
  await deleteLocally(event, [...new Set([
    '/', '/blog', ...pagePaths, ...jsonPaths, ...markdownPaths,
    ...GLOBAL_CONTENT_CACHE_PATHS, ...SETTINGS_CACHE_PATHS,
  ])], replaced)
}
