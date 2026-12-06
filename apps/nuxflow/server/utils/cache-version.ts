import { useRuntimeConfig } from 'nitropack/runtime'
import type { H3Event } from 'h3'
import { getCfBindings } from './cf-env'
import { getPoolId } from './control-plane'
import { createIsolateCache } from './isolate-cache'

// KVNamespace is a global ambient type from worker-configuration.d.ts — no import needed.

/**
 * Per-site cache version, stored in KV and included in every edge-cache key — the full-page
 * HTML cache (page-cache.ts) and the JSON/feed/Markdown cache (edge-cache.ts) — so that
 * "clear this site's cache" is one KV write instead of deleting entries one by one.
 *
 * Why not just delete entries: the Workers Cache API only ever touches the data centre
 * handling the current request, so a delete after an edit left every other location
 * serving the old page for up to the cache TTL (an hour). And a request may make at most
 * 1,000 Cache API calls, so clearing every page of a site stopped partway past ~250
 * pages. A new version number makes every old entry unreachable everywhere at once —
 * within about a minute, the time KV takes to show a new value in every location
 * (VERSION_CACHE_TTL_SECONDS plus the short in-isolate cache below). Old entries are never
 * deleted; they just stop being read and expire on their own.
 *
 * Where there's no KV binding (unit/integration tests, a deployment without PLUGIN_KV),
 * the version is a constant and edge-cache.ts falls back to deleting entries locally.
 */

const keyFor = (siteId: string) => `cache-version:${siteId}`

/** The version used when there's no KV binding to keep one in. */
export const FALLBACK_CACHE_VERSION = '0'

// How long KV keeps a read value in the reading location (Cloudflare's minimum is 30 s).
const VERSION_CACHE_TTL_SECONDS = 30
// On top of that, each isolate remembers the version briefly, since a single page render
// reads it several times (the page itself, then each JSON route its SSR fetches), and a
// busy isolate would otherwise pay a billed KV read for it every few seconds per site.
// KV itself takes up to about a minute to show a new value everywhere, so 15 s here barely
// moves the worst case; the isolate that made the edit sees the new version at once.
const ISOLATE_TTL_MS = 30_000
// KV accepts at most one write per second to the same key.
const MIN_WRITE_INTERVAL_MS = 1_100

const isolateCache = createIsolateCache<string>(ISOLATE_TTL_MS)
const lastWriteAt = createIsolateCache<number>(60_000)

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export async function readCacheVersion(kv: KVNamespace | null, siteId: string): Promise<string> {
  const cached = isolateCache.get(siteId)
  if (cached !== undefined) return cached
  if (!kv) return FALLBACK_CACHE_VERSION

  let value: string
  try {
    value = (await kv.get(keyFor(siteId), { cacheTtl: VERSION_CACHE_TTL_SECONDS })) ?? FALLBACK_CACHE_VERSION
  } catch (err) {
    // Never break a page over this: keep using the fallback.
    console.error('[cache-version] read failed', err)
    return FALLBACK_CACHE_VERSION
  }
  isolateCache.set(siteId, value)
  return value
}

/**
 * Starts a new cache version for `siteId`. Returns false when there's no KV binding or the
 * write failed — callers then fall back to deleting entries locally.
 */
/** Forgets a deleted site's cache version (site-deletion.ts). */
export async function deleteCacheVersion(kv: KVNamespace | null, siteId: string): Promise<void> {
  isolateCache.delete(siteId)
  lastWriteAt.delete(siteId)
  if (kv) await kv.delete(keyFor(siteId))
}

export async function bumpCacheVersionInKv(kv: KVNamespace | null, siteId: string): Promise<boolean> {
  if (!kv) return false

  const wait = (lastWriteAt.get(siteId) ?? 0) + MIN_WRITE_INTERVAL_MS - Date.now()
  if (wait > 0) await sleep(wait)

  // A fresh random value rather than read-and-increment, so two writers racing can't both
  // land on the same "next" number. It starts with the time of the clear, which
  // cacheMaxAgeFor() reads (`<time base36>-<random>`).
  const value = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      lastWriteAt.set(siteId, Date.now())
      await kv.put(keyFor(siteId), value)
      isolateCache.set(siteId, value)
      return true
    } catch (err) {
      // Most likely another isolate wrote the same key within the same second.
      if (attempt === 0) await sleep(MIN_WRITE_INTERVAL_MS)
      else console.error('[cache-version] write failed', err)
    }
  }
  return false
}

/**
 * The version as it goes into a cache key: also naming the site and the Worker that wrote
 * the entry. The Cache API is shared by every Worker on a zone, so with member pools
 * (control-plane.ts) the control plane and a pool can both answer the same address — e.g.
 * before a site's route reaches the router, or after the site moves pool — and must never
 * read each other's entries, whose versions live in different KV namespaces.
 *
 * It also names the build: a page cached before a deploy points at the old build's script
 * files, which the new deploy no longer serves, so that copy had no working JavaScript
 * until it expired (up to an hour) — found when a cached /setup ignored a fix.
 */
function scopedVersion(siteId: string | null, version: string): string {
  const build = buildTag()
  return `${getPoolId() ?? 'cp'}.${siteId ?? '-'}.${version}${build ? `.${build}` : ''}`
}

/** A short form of Nuxt's per-build id, or '' where there is none (tests). */
function buildTag(): string {
  try {
    const id = (useRuntimeConfig().app as { buildId?: string } | undefined)?.buildId
    return typeof id === 'string' ? id.replace(/[^a-z0-9]/gi, '').slice(0, 8) : ''
  } catch {
    return ''
  }
}

export async function getCacheVersion(event: H3Event, siteId: string): Promise<string> {
  return scopedVersion(siteId, await readCacheVersion(getCfBindings(event).kv, siteId))
}

/** The current version for the request's own site (the fallback when no site resolved). */
export function currentCacheVersion(event: H3Event): Promise<string> {
  const siteId = event.context.siteId
  return siteId ? getCacheVersion(event, siteId) : Promise.resolve(scopedVersion(null, FALLBACK_CACHE_VERSION))
}

export function bumpCacheVersion(event: H3Event, siteId: string): Promise<boolean> {
  return bumpCacheVersionInKv(getCfBindings(event).kv, siteId)
}

/**
 * How long after a cache clear a freshly rendered page or JSON response may still be built
 * from old data. A clear starts a new version at once, but what a render reads keeps old
 * values a little longer in other isolates and locations: the active theme, appearance and
 * settings sit in isolate caches (up to 60 s) and KV's per-location read cache (up to
 * 60 s), and replica reads can lag. A render in that window used to be stored under the
 * *new* version for the full hour — after installing a theme bundle, pages showed the new
 * demo content with the old theme (or the reverse) long after the change. So for a while
 * after a clear, entries are kept only briefly and re-rendered once the inputs agree.
 */
export const CACHE_SETTLE_MS = 150_000
/** Edge lifetime of anything cached during that window. */
export const SETTLING_MAX_AGE_SECONDS = 30

/** When the raw version `value` was written (bumpCacheVersionInKv), or null for older forms. */
export function cacheVersionTime(value: string): number | null {
  const match = /^([0-9a-z]+)-[0-9a-z]*$/.exec(value)
  if (!match) return null
  const time = Number.parseInt(match[1]!, 36)
  return Number.isFinite(time) ? time : null
}

/**
 * The edge `max-age` for an entry stored under `scoped` (from getCacheVersion()):
 * `maxAgeSeconds`, or SETTLING_MAX_AGE_SECONDS shortly after the cache was cleared.
 */
export function cacheMaxAgeFor(scoped: string, maxAgeSeconds: number, now = Date.now()): number {
  // scopedVersion(): `<pool|cp>.<site|->.<version>[.<build>]` — none of the parts has a dot.
  const time = cacheVersionTime(scoped.split('.')[2] ?? '')
  if (time === null || now - time >= CACHE_SETTLE_MS) return maxAgeSeconds
  return Math.min(maxAgeSeconds, SETTLING_MAX_AGE_SECONDS)
}

/** Query parameter carrying the cache version inside a cache key. */
export const CACHE_VERSION_PARAM = '__nfc'

/** `url` as a cache key under `version`. */
export function versionedCacheUrl(url: string, version: string): string {
  return `${url}${url.includes('?') ? '&' : '?'}${CACHE_VERSION_PARAM}=${encodeURIComponent(version)}`
}

/** Test hook: forget isolate-level state. */
export function resetCacheVersionState(): void {
  isolateCache.clear()
  lastWriteAt.clear()
}
