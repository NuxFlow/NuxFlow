import { redirects } from '@nuxflow/db/schema'
import { and, eq, sql } from 'drizzle-orm'
import { createIsolateCache } from './isolate-cache'
import type { Db } from './db'

export type RedirectEntry = { id: string; to: string; statusCode: number }

interface WildcardRule {
  id: string
  from: string
  to: string
  statusCode: number
  /** Path segments split on '/', e.g. ['old-blog', '*'] or ['posts', '*', 'comments']. */
  segments: string[]
  /** True when the last segment is '*' (matches one or more trailing segments). */
  trailingSplat: boolean
  /** Count of literal characters before the first '*', used to prefer more specific rules. */
  prefixLen: number
}

interface RedirectStore {
  exact: Map<string, RedirectEntry>
  wildcards: WildcardRule[]
}

// A site's whole redirect table is loaded once and cached per-isolate, rather than one
// `WHERE siteId = ? AND from = ?` lookup per request. Two call sites need this exact fact
// on every single public page view — server/middleware/05.redirects.ts (every non-API/
// non-admin navigation) and server/api/public/pages/[...slug].get.ts's own route handler
// (direct/headless API callers, which the middleware skips) — so without a shared cache
// the same row was being fetched from D1 twice per browser page load. 30s matches the
// site-domain cache TTL in 02.multi-site.ts; redirect create/delete routes clear the
// affected site's entry immediately so a same-isolate caller never has to wait out the TTL.
const _cache = createIsolateCache<RedirectStore>(30_000)

export function clearRedirectCache(siteId?: string): void {
  if (siteId) _cache.delete(siteId)
  else _cache.clear()
}

/**
 * Canonical form of a redirect's `from` path, applied both when a rule is saved and when
 * a request is matched: query string and fragment dropped, trailing slash removed (except
 * for `/` itself), and lower-cased — so `/Old-Page/` and `/old-page?utm=x` both hit a
 * `/old-page` rule.
 */
export function normalizeRedirectPath(path: string): string {
  let p = path.split(/[?#]/, 1)[0] ?? ''
  try {
    p = decodeURI(p)
  } catch { /* keep as-is when malformed */ }
  if (!p.startsWith('/')) p = `/${p}`
  p = p.replace(/\/{2,}/g, '/')
  if (p.length > 1) p = p.replace(/\/+$/, '')
  return p.toLowerCase()
}

/** Carries the incoming query string over to a target that doesn't set its own. */
export function redirectTarget(to: string, search: string): string {
  if (!search || to.includes('?')) return to
  const hashIndex = to.indexOf('#')
  return hashIndex === -1 ? `${to}${search}` : `${to.slice(0, hashIndex)}${search}${to.slice(hashIndex)}`
}

function compileWildcard(r: { id: string; from: string; to: string; statusCode: number }): WildcardRule {
  const norm = normalizeRedirectPath(r.from)
  const segments = norm.split('/').filter(Boolean)
  const starIdx = norm.indexOf('*')
  return {
    id: r.id,
    from: norm,
    to: r.to,
    statusCode: r.statusCode,
    segments,
    trailingSplat: segments[segments.length - 1] === '*',
    prefixLen: starIdx === -1 ? norm.length : starIdx,
  }
}

// Matches a normalized request path against a wildcard rule (linear-time segment scan —
// never compiles user input into a RegExp). Supports:
// - trailing splat (`/old-blog/*` matches `/old-blog/a` and `/old-blog/a/b`, capturing `a` or `a/b`)
// - single-segment wildcards (`/posts/*/comments` matches `/posts/hello/comments`, capturing `hello`)
// Substitutes `$1`, `$2`, … (and `*` as an alias for `$1`) in the destination.
export function matchWildcardRule(rule: WildcardRule, normPath: string): RedirectEntry | null {
  const pathSegments = normPath.split('/').filter(Boolean)
  const pattern = rule.segments
  const captures: string[] = []

  if (rule.trailingSplat) {
    const fixedCount = pattern.length - 1
    if (pathSegments.length < pattern.length) return null
    for (let i = 0; i < fixedCount; i++) {
      const seg = pattern[i]!
      if (seg === '*') {
        captures.push(pathSegments[i]!)
      } else if (seg !== pathSegments[i]) {
        return null
      }
    }
    captures.push(pathSegments.slice(fixedCount).join('/'))
  } else {
    if (pathSegments.length !== pattern.length) return null
    for (let i = 0; i < pattern.length; i++) {
      const seg = pattern[i]!
      if (seg === '*') {
        captures.push(pathSegments[i]!)
      } else if (seg !== pathSegments[i]) {
        return null
      }
    }
  }

  if (rule.statusCode === 410) {
    return { id: rule.id, to: '', statusCode: 410 }
  }

  let to = rule.to
  for (let i = 0; i < captures.length; i++) {
    to = to.replaceAll(`$${i + 1}`, captures[i]!)
  }
  if (captures.length > 0 && to.includes('*')) {
    to = to.replace('*', captures[0]!)
  }
  return { id: rule.id, to, statusCode: rule.statusCode }
}

async function loadRedirectStore(db: Db, siteId: string): Promise<RedirectStore> {
  const cached = _cache.get(siteId)
  if (cached) return cached

  const rows = await db.query.redirects.findMany({
    where: eq(redirects.siteId, siteId),
    columns: { id: true, from: true, to: true, statusCode: true },
  })
  const exact = new Map<string, RedirectEntry>()
  const wildcards: WildcardRule[] = []
  for (const r of rows) {
    const norm = normalizeRedirectPath(r.from)
    if (norm.includes('*')) {
      wildcards.push(compileWildcard(r))
    } else {
      exact.set(norm, { id: r.id, to: r.to, statusCode: r.statusCode })
    }
  }
  // Most-specific wildcard first (e.g. `/blog/2024/*` before `/blog/*`).
  wildcards.sort((a, b) => b.prefixLen - a.prefixLen || b.segments.length - a.segments.length)

  const store: RedirectStore = { exact, wildcards }
  _cache.set(siteId, store)
  return store
}

/** Looks up a redirect for a request path (exact match first, then wildcard patterns). */
export async function findRedirect(db: Db, siteId: string, path: string): Promise<RedirectEntry | null> {
  const store = await loadRedirectStore(db, siteId)
  const norm = normalizeRedirectPath(path)
  const exact = store.exact.get(norm)
  if (exact) return exact
  for (const rule of store.wildcards) {
    const matched = matchWildcardRule(rule, norm)
    if (matched) return matched
  }
  return null
}

/** Increments hit_count and updates last_used_at for a matched redirect (best-effort, backgrounded via waitUntil). */
export async function recordRedirectHit(db: Db, siteId: string, redirectId: string): Promise<void> {
  await db.update(redirects)
    .set({
      hitCount: sql`${redirects.hitCount} + 1`,
      lastUsedAt: sql`(datetime('now'))`,
    })
    .where(and(eq(redirects.siteId, siteId), eq(redirects.id, redirectId)))
}
