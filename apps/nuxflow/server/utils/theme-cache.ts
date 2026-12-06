// Per-isolate cache: which theme is active rarely changes (only on explicit
// activate/reset/customizer-publish calls), but without this every single
// public SSR render hit D1 for it — unlike the appearance-settings cache,
// which already caches for the same reason.
//
// Backed by a shared KV layer (kv-cache.ts) as the second lookup tier, mirroring the
// theme CSS *content* lookup right below in this same concern area (see cf-theme-kv.ts) —
// without it, every new isolate/colo/cold-start paid a full D1 round trip before its own
// 60s isolate cache warmed up.
import type { H3Event } from 'h3'
import { createIsolateCache } from './isolate-cache'
import { kvReadThrough, kvCacheDelete } from './kv-cache'
import { getCfBindings } from './cf-env'
import { readCacheVersion } from './cache-version'

export type ActiveTheme = { id: string; hasCss: boolean; packageName: string; cssVersion: number } | null

// Remembered together with the site's cache version (cache-version.ts) it was read under.
// Every change of active theme ends by starting a new cache version (purgeAllPublicPages),
// so an entry from an older version is simply not used — in every isolate and location,
// at the same moment the page cache moves on. Before, a page rendered elsewhere with the
// old theme still in this cache was stored under the new version for an hour.
const cache = createIsolateCache<{ version: string; theme: ActiveTheme }>(60_000)

const ACTIVE_THEME_KV_TTL_SECONDS = 300

// The KV key names the version too: a new version is a key nothing has written yet, so no
// location can serve an old value from KV's read cache, and a slow reader that loaded the
// old row just before a switch can only write it under the old version's key.
function activeThemeKvKey(siteId: string, version: string): string {
  return `theme-active:${siteId}:${version}`
}

/**
 * isolate cache -> KV -> `load()` (the D1 query for the site's active theme row), all
 * under the site's current cache version. Populates both the isolate cache and KV on a
 * miss. `load` is supplied by the caller (site-styles.ts) and must read the primary: its
 * result is shared through KV, so a lagging replica's answer would spread to every location.
 */
export async function resolveActiveTheme(
  event: H3Event,
  siteId: string,
  load: () => Promise<ActiveTheme>,
): Promise<ActiveTheme> {
  const version = await readCacheVersion(getCfBindings(event).kv, siteId)
  const cached = cache.get(siteId)
  if (cached && cached.version === version) return cached.theme

  const active = await kvReadThrough<ActiveTheme>(
    event,
    activeThemeKvKey(siteId, version),
    ACTIVE_THEME_KV_TTL_SECONDS,
    load,
  ) ?? null
  cache.set(siteId, { version, theme: active })
  return active
}

/**
 * Call after any write that changes which theme is active for a site (activate, reset,
 * delete-the-active-theme, customizer publish). Clears this isolate's entry and the KV
 * entry for the current version, so this isolate's next render is right at once. Other
 * isolates and locations move on with the cache version the caller's purge starts.
 */
export async function clearActiveThemeCache(event: H3Event, siteId: string): Promise<void> {
  cache.delete(siteId)
  const version = await readCacheVersion(getCfBindings(event).kv, siteId)
  await kvCacheDelete(event, activeThemeKvKey(siteId, version))
}

// Caches the already-sanitized CSS *content* for a theme, not just which theme is
// active — without this, every public SSR render re-fetched the CSS from KV (and
// re-ran the sanitizer regexes over it) on every single request. `undefined` = not
// yet cached; `null` = cached "this theme has no CSS in KV".
const cssCache = createIsolateCache<string | null>(60_000, 50)

function cssCacheKey(siteId: string, themeId: string): string {
  return `${siteId}:${themeId}`
}

export function getCachedThemeCss(siteId: string, themeId: string): string | null | undefined {
  return cssCache.get(cssCacheKey(siteId, themeId))
}

export function setCachedThemeCss(siteId: string, themeId: string, css: string | null): void {
  cssCache.set(cssCacheKey(siteId, themeId), css)
}

export function clearCachedThemeCss(siteId: string, themeId: string): void {
  cssCache.delete(cssCacheKey(siteId, themeId))
}
