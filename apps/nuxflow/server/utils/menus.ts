import type { H3Event } from 'h3'
import { z } from 'zod'
import { purgeEdgeCache, purgeAllPublicPages } from './edge-cache'
import { waitUntil } from './cf-env'
import { and, eq, inArray, isNull, ne } from 'drizzle-orm'
import { contentItems, menus } from '@nuxflow/db/schema'
import type { Db } from './db'
import { withPublicPaths } from './seo'
import type { MenuItem, MenuLink } from '../../shared/lib/menu-types'

// Shared by the menu routes (server/api/v1/menus/*) and the MCP menu tools.

export const MENU_LOCATIONS = ['header', 'footer', 'sidebar'] as const

// A link's address: a site path, #anchor, http(s), mailto: or tel: — never javascript: and
// friends (NuxtLink neutralises those, but they shouldn't be stored at all).
const menuUrl = z.string().max(2048).refine(v => /^(?:\/(?!\/)|#|https?:\/\/|mailto:|tel:)/i.test(v.trim()) || v.trim() === '/', 'Use a site path like /about, a full https:// address, mailto: or tel:')

const menuLinkFields = {
  id: z.string().optional(),
  label: z.string(),
  type: z.enum(['page', 'url']).optional(),
  url: menuUrl.optional(),
  contentId: z.string().optional(),
  slug: z.string().optional(),
  target: z.enum(['_self', '_blank']).default('_self'),
}

/** A menu's items: links with at most one level of children. */
export const menuItemsSchema = z.array(z.object({
  ...menuLinkFields,
  children: z.array(z.object(menuLinkFields)).default([]),
}))

/**
 * Purges what a menu change can affect: each location's public menu JSON, and — because
 * header/footer menus render into every page's shared chrome — every cached public page.
 */
export async function purgeMenuLocations(event: H3Event, siteId: string, locations: (string | null | undefined)[]): Promise<void> {
  const unique = [...new Set(locations.filter((l): l is string => Boolean(l)))]
  if (!unique.length) return
  await purgeEdgeCache(event, unique.map(l => `/api/public/menus/${l}`))
  // Header, footer and sidebar menus are all rendered into every page.
  if (unique.some(l => (MENU_LOCATIONS as readonly string[]).includes(l))) {
    waitUntil(event, purgeAllPublicPages(event, siteId).catch((err) => {
      console.error('[menus] Failed to purge page cache after a menu change:', err)
    }))
  }
}

/**
 * A public menu's items with each page link's current address (`path`): a renamed page's
 * link follows it, the homepage is `/`, and a link to a page that's gone or no longer
 * published is left out rather than shown as a dead link.
 */
export async function resolvePublicMenuLinks(db: Db, siteId: string, items: MenuItem[], locale?: string | null): Promise<MenuItem[]> {
  const ids = [...new Set(items.flatMap(i => [i, ...(i.children ?? [])]).filter(l => l.type !== 'url' && l.contentId).map(l => l.contentId!))]
  if (!ids.length) return items
  // On a page in another language, a link to an original goes to its published translation
  // in that language when there is one — so a single menu works for every language.
  const translationOf = new Map<string, string>()
  if (locale) {
    const translated = await db.select({ id: contentItems.id, sourceItemId: contentItems.sourceItemId })
      .from(contentItems)
      .where(and(eq(contentItems.siteId, siteId), inArray(contentItems.sourceItemId, ids.slice(0, 90)), eq(contentItems.locale, locale), eq(contentItems.status, 'published'), eq(contentItems.visibility, 'public')))
    for (const t of translated) if (t.sourceItemId) translationOf.set(t.sourceItemId, t.id)
    ids.push(...translationOf.values())
  }
  const rows = await db.select({ id: contentItems.id, slug: contentItems.slug, locale: contentItems.locale, sourceItemId: contentItems.sourceItemId })
    .from(contentItems)
    .where(and(eq(contentItems.siteId, siteId), inArray(contentItems.id, ids.slice(0, 90)), eq(contentItems.status, 'published'), eq(contentItems.visibility, 'public')))
  const paths = new Map((await withPublicPaths(db, siteId, rows)).map(r => [r.id, r.path]))
  const resolve = <T extends MenuLink>(link: T): T | null => {
    if (link.type === 'url' || !link.contentId) return link
    const path = paths.get(translationOf.get(link.contentId) ?? link.contentId) ?? paths.get(link.contentId)
    return path ? { ...link, path } : null
  }
  return items
    .map(i => { const top = resolve(i); return top ? { ...top, children: (i.children ?? []).map(resolve).filter((c): c is MenuLink => c !== null) } : null })
    .filter((i): i is MenuItem => i !== null)
}

/** Statements that free `location` from every other menu on the site for the same language (one menu per place, per language). */
export function freeMenuLocation(db: Db, siteId: string, location: string, exceptId: string, locale: string | null = null) {
  return db.update(menus).set({ location: null }).where(and(eq(menus.siteId, siteId), eq(menus.location, location), locale ? eq(menus.locale, locale) : isNull(menus.locale), ne(menus.id, exceptId)))
}
