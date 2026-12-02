// Which Worker a request goes to. Kept apart from index.ts so it can be tested without a
// Workers runtime (apps/nuxflow/tests/unit/router.test.ts).
import { directoryKey, normalizeHostname, poolBindingName } from '../../../apps/nuxflow/shared/lib/pool-id'

/** What the router uses of a KV namespace. */
export interface DirectoryReader {
  get(key: string, options?: { cacheTtl?: number }): Promise<string | null>
}

/** What the router uses of a service binding. */
export interface ServiceFetcher {
  fetch(request: Request): Promise<Response>
}

export interface RouterEnv {
  /** The control plane's PLUGIN_KV namespace, where it writes the site directory. */
  DIRECTORY: DirectoryReader
  /** The control plane Worker: every address the directory doesn't list. */
  CONTROL_PLANE: ServiceFetcher
  /** POOL_<ID>: one service binding per member pool (its default entrypoint). */
  [binding: string]: unknown
}

// The directory changes rarely (a site created, moved, or given a new address) — a
// minute's delay is fine, and Cloudflare keeps the answer at the edge for that long.
export const DIRECTORY_CACHE_TTL_SECONDS = 60
const DIRECTORY_ISOLATE_TTL_MS = DIRECTORY_CACHE_TTL_SECONDS * 1000
const DIRECTORY_MAX_ENTRIES = 5000

const _directoryCache = new Map<string, { poolId: string | null; expires: number }>()

/** Test hook: clear the per-isolate directory cache. */
export function resetDirectoryCache(): void {
  _directoryCache.clear()
}

function getCachedPoolId(host: string, now: number): string | null | undefined {
  const entry = _directoryCache.get(host)
  if (!entry) return undefined
  if (entry.expires > now) return entry.poolId
  _directoryCache.delete(host)
  return undefined
}

function setCachedPoolId(host: string, poolId: string | null, now: number): void {
  if (_directoryCache.size >= DIRECTORY_MAX_ENTRIES) {
    for (const [k, v] of _directoryCache) {
      if (v.expires <= now) _directoryCache.delete(k)
    }
    for (const k of _directoryCache.keys()) {
      if (_directoryCache.size < DIRECTORY_MAX_ENTRIES) break
      _directoryCache.delete(k)
    }
  }
  _directoryCache.delete(host)
  _directoryCache.set(host, { poolId, expires: now + DIRECTORY_ISOLATE_TTL_MS })
}

function isFetcher(value: unknown): value is ServiceFetcher {
  return typeof value === 'object' && value !== null && typeof (value as ServiceFetcher).fetch === 'function'
}

export interface PickTargetResult {
  target: ServiceFetcher | null
  poolId: string | null
  missingBinding?: string
}

/**
 * The pool serving this request's address, or the control plane. If a directory entry
 * points to a pool whose service binding is missing here, returns `target: null` so the
 * router answers 503 instead of silently 404ing on the control plane.
 */
export async function pickTarget(request: Request, env: RouterEnv): Promise<PickTargetResult> {
  const url = new URL(request.url)

  // The Host header first, the URL as fallback — the same header the pool's own site lookup
  // (server/middleware/02.multi-site.ts) reads, so the two can never disagree.
  const host = normalizeHostname(request.headers.get('host') || url.hostname)
  let poolId: string | null = null
  if (host) {
    const now = Date.now()
    const cached = getCachedPoolId(host, now)
    if (cached !== undefined) {
      poolId = cached
    } else {
      try {
        poolId = await env.DIRECTORY.get(directoryKey(host), { cacheTtl: DIRECTORY_CACHE_TTL_SECONDS })
        setCachedPoolId(host, poolId, now)
      } catch (err) {
        console.error(`[router] Directory lookup for ${host} failed; sending it to the control plane:`, err)
      }
    }
  }
  if (poolId) {
    const binding = poolBindingName(poolId)
    const pool = env[binding]
    if (isFetcher(pool)) return { target: pool, poolId }
    console.error(`[router] ${host} belongs to pool "${poolId}", but this router has no ${binding} binding.`)
    return { target: null, poolId, missingBinding: binding }
  }
  return { target: env.CONTROL_PLANE, poolId: null }
}
