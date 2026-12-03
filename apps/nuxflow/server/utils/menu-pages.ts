import { and, eq, inArray } from 'drizzle-orm'
import { contentItems } from '@nuxflow/db/schema'
import type { Db } from './db'
import { IN_LIST_CHUNK } from './db-helpers'
import { withPublicPaths } from './seo'
import { chunk } from '../../shared/lib/array'
import type { MenuPageInfo } from '../../shared/lib/menu-types'

/**
 * For the menu editor: each page link's page as it is now (its address after any rename,
 * and whether the site shows the link — public menus hide links to anything not published
 * and public). Keyed by content id; a deleted page is simply absent.
 */
export async function menuPageInfo(db: Db, siteId: string, items: unknown[]): Promise<Record<string, MenuPageInfo>> {
  const ids = new Set<string>()
  const collect = (link: unknown) => {
    if (typeof link !== 'object' || link === null) return
    const l = link as { type?: unknown; contentId?: unknown; children?: unknown }
    if (l.type !== 'url' && typeof l.contentId === 'string') ids.add(l.contentId)
    if (Array.isArray(l.children)) l.children.forEach(collect)
  }
  items.forEach(collect)
  if (!ids.size) return {}

  const rows = (await Promise.all(chunk([...ids], IN_LIST_CHUNK).map(part =>
    db.select({ id: contentItems.id, slug: contentItems.slug, title: contentItems.title, status: contentItems.status, visibility: contentItems.visibility, locale: contentItems.locale, sourceItemId: contentItems.sourceItemId })
      .from(contentItems)
      .where(and(eq(contentItems.siteId, siteId), inArray(contentItems.id, part))),
  ))).flat()
  const withPaths = await withPublicPaths(db, siteId, rows)
  return Object.fromEntries(withPaths.map(r => [r.id, { path: r.path, title: r.title, status: r.status, visibility: r.visibility }]))
}
