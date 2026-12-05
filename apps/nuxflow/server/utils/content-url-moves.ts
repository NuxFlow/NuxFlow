import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { contentItems } from '@nuxflow/db/schema'
import type { Db } from './db'
import { itemPublicPath } from './public-page'
import { redirectMovedPaths } from './redirects'
import { indexablePathsForItems, submitToIndexNow } from './indexnow'
import { waitUntil } from './cf-env'

// What a content write does to the item's public URLs, shared by the REST content routes and
// the MCP tools so both leave the same 301s and tell search engines the same things.

interface UrlItem { slug: string; locale: string | null; sourceItemId: string | null }
interface WrittenItem extends UrlItem { id: string; status: string; visibility: string; typeId: string; metaRobots?: string | null; canonicalUrl?: string | null }

export interface ContentUrlMoves {
  oldPath: string
  newPath: string
  /** Old public paths and where they now live: the item and, for a source item, its translations. */
  moves: { from: string; to: string }[]
}

/**
 * The item's public path before and after a write, and every path its slug change moved —
 * a translation is served at /{locale}/{source slug}, so renaming a source item moves its
 * translations too.
 */
export async function contentUrlMoves(db: Db, siteId: string, before: UrlItem & { id: string }, after: UrlItem): Promise<ContentUrlMoves> {
  const [oldPath, newPath] = await Promise.all([itemPublicPath(db, siteId, before), itemPublicPath(db, siteId, after)])
  const moves: { from: string; to: string }[] = []
  if (after.slug !== before.slug) {
    moves.push({ from: `/${before.slug}`, to: newPath })
    if (oldPath !== `/${before.slug}`) moves.push({ from: oldPath, to: newPath })
    if (!before.sourceItemId) {
      const translations = await db.query.contentItems.findMany({
        where: and(eq(contentItems.siteId, siteId), eq(contentItems.sourceItemId, before.id)),
        columns: { locale: true },
      })
      for (const t of translations) {
        moves.push({
          from: before.slug === 'home' ? `/${t.locale}` : `/${t.locale}/${before.slug}`,
          to: after.slug === 'home' ? `/${t.locale}` : `/${t.locale}/${after.slug}`,
        })
      }
    }
  }
  return { oldPath, newPath, moves }
}

/**
 * A published URL that moves keeps its search ranking and inbound links only if the old
 * address 301s to the new one — written here (chain-flattened) rather than left for someone
 * to remember in Admin → SEO → Redirects.
 */
export async function redirectContentMoves(db: Db, siteId: string, wasPublished: boolean, moves: ContentUrlMoves['moves']): Promise<void> {
  if (wasPublished && moves.length) await redirectMovedPaths(db, siteId, moves)
}

/**
 * IndexNow: tell participating search engines about a live URL's appearance, change or
 * removal (unpublish, archive, visibility change, delete), in the background. Throttled per
 * URL inside submitToIndexNow, since editors autosave published pages repeatedly.
 */
export function notifyIndexNow(
  event: H3Event,
  db: Db,
  siteId: string,
  before: WrittenItem | null,
  after: WrittenItem | null,
  urls: { oldPath?: string; newPath?: string; moves?: ContentUrlMoves['moves'] } = {},
): void {
  const wasLive = before?.status === 'published'
  const isLive = after?.status === 'published'
  if (!wasLive && !isLive) return
  waitUntil(event, (async () => {
    const paths: string[] = []
    const afterPaths = after && isLive && after.visibility === 'public'
      ? await indexablePathsForItems(db, siteId, [after])
      : []
    if (after && isLive && after.visibility === 'public') paths.push(...afterPaths)
    else if (after && urls.newPath) paths.push(urls.newPath)
    // A live page that just left the index (noindexed, canonicalised to another address)
    // while staying published: ping its address too, so engines recrawl it and drop it
    // rather than keeping the old copy until their next visit.
    if (wasLive && before?.visibility === 'public' && isLive && after?.visibility === 'public') {
      for (const p of await indexablePathsForItems(db, siteId, [before])) {
        if (!afterPaths.includes(p)) paths.push(p)
      }
    }
    if (wasLive) {
      if (!after && urls.oldPath) paths.push(urls.oldPath)
      paths.push(...(urls.moves ?? []).map(m => m.from))
    }
    if (paths.length) await submitToIndexNow(db, siteId, [...new Set(paths)])
  })().catch(err => console.error('[indexnow] Content change notification failed:', err)))
}
