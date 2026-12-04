import type { H3Event } from 'h3'
import { z } from 'zod'
import { purgeEdgeCache, purgeAllPublicPages } from './edge-cache'
import { waitUntil } from './cf-env'
import { and, eq, inArray, isNull, ne } from 'drizzle-orm'
import { contentItems, menus } from '@nuxflow/db/schema'
import type { Db } from './db'
import { withPublicPaths } from './seo'
import { MENU_AUDIENCES, MENU_ICONS, MENU_LINK_RELS } from '../../shared/lib/menu-types'
import type { MenuItem, MenuLink } from '../../shared/lib/menu-types'
import { chunk } from '../../shared/lib/array'
import { IN_LIST_CHUNK } from './db-helpers'
import { ulid } from 'ulid'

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
  icon: z.enum(MENU_ICONS).optional(),
  // nofollow/sponsored only mean something on an outside address; the site ignores them on a page link.
  rel: z.enum(MENU_LINK_RELS).optional(),
  // Only these visitors see it (decided in the browser; tidiness, not access control).
  show: z.enum(MENU_AUDIENCES).optional(),
}

/**
 * A menu's items: links with at most one level of children. A top-level item may instead be
 * a `heading` (no address — on the site it only opens its drop-down) and may be shown as a
 * `button` (header only); neither applies to a child.
 */
export const menuItemsSchema = z.array(z.object({
  ...menuLinkFields,
  type: z.enum(['page', 'url', 'heading']).optional(),
  style: z.enum(['link', 'button']).optional(),
  children: z.array(z.object(menuLinkFields)).default([]),
}).refine(i => i.type !== 'heading' || i.label.trim() !== '', 'A heading needs a label'))

/**
 * Purges what a menu change can affect: each location's public menu JSON (and the menu's own,
 * by id, when given), and — because header/footer menus render into every page's shared chrome,
 * and a Links block can show any menu in any page — every cached public page.
 */
export async function purgeMenuLocations(event: H3Event, siteId: string, locations: (string | null | undefined)[], menuId?: string): Promise<void> {
  const unique = [...new Set([...locations, menuId].filter((l): l is string => Boolean(l)))]
  if (!unique.length) return
  await purgeEdgeCache(event, unique.map(l => `/api/public/menus/${l}`))
  // Header, footer and sidebar menus are all rendered into every page; a Links block may be in any.
  if (menuId || unique.some(l => (MENU_LOCATIONS as readonly string[]).includes(l))) {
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
  if (!ids.length) return items.filter(i => !(i.type === 'heading' && !(i.children ?? []).length))
  // On a page in another language, a link to an original goes to its published translation
  // in that language when there is one — so a single menu works for every language.
  // In chunks: D1 takes at most 100 parameters a statement, and a big menu has more links.
  const translationOf = new Map<string, string>()
  if (locale) {
    for (const part of chunk(ids, IN_LIST_CHUNK)) {
      const translated = await db.select({ id: contentItems.id, sourceItemId: contentItems.sourceItemId })
        .from(contentItems)
        .where(and(eq(contentItems.siteId, siteId), inArray(contentItems.sourceItemId, part), eq(contentItems.locale, locale), eq(contentItems.status, 'published'), eq(contentItems.visibility, 'public')))
      for (const t of translated) if (t.sourceItemId) translationOf.set(t.sourceItemId, t.id)
    }
    ids.push(...translationOf.values())
  }
  const rows = (await Promise.all(chunk(ids, IN_LIST_CHUNK).map(part =>
    db.select({ id: contentItems.id, slug: contentItems.slug, locale: contentItems.locale, sourceItemId: contentItems.sourceItemId })
      .from(contentItems)
      .where(and(eq(contentItems.siteId, siteId), inArray(contentItems.id, part), eq(contentItems.status, 'published'), eq(contentItems.visibility, 'public'))),
  ))).flat()
  const paths = new Map((await withPublicPaths(db, siteId, rows)).map(r => [r.id, r.path]))
  const resolve = <T extends MenuLink>(link: T): T | null => {
    if (link.type === 'url' || !link.contentId) return link
    const path = paths.get(translationOf.get(link.contentId) ?? link.contentId) ?? paths.get(link.contentId)
    return path ? { ...link, path } : null
  }
  return items
    .map(i => { const top = resolve(i); return top ? { ...top, children: (i.children ?? []).map(resolve).filter((c): c is MenuLink => c !== null) } : null })
    // A heading only opens its drop-down: with nothing left under it, it isn't shown.
    .filter((i): i is MenuItem => i !== null && !(i.type === 'heading' && i.children.length === 0))
}

type StoredMenuItem = z.infer<typeof menuItemsSchema>[number]
type StoredMenuLink = StoredMenuItem | StoredMenuItem['children'][number]

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * For a backup: each page link's `slug` refreshed from its item's current slug (a link keeps
 * the slug it had when it was added, so a renamed page's would be out of date). Restore
 * finds the page by this slug, because restored content gets new ids.
 */
export function withCurrentMenuSlugs(items: unknown[], slugById: Map<string, string>): unknown[] {
  const refresh = (link: unknown): unknown => {
    if (!isRecord(link)) return link
    const slug = typeof link.contentId === 'string' ? slugById.get(link.contentId) : undefined
    const children = Array.isArray(link.children) ? { children: link.children.map(refresh) } : {}
    return { ...link, ...(slug !== undefined && { slug }), ...children }
  }
  return items.map(refresh)
}

/**
 * A backup's menu items made fit for this site: items that don't pass the save rules are left
 * out (a backup is user-editable), and each page link is pointed at this site's item with its
 * slug — restored content gets new ids. A link whose page isn't here keeps its old id (hidden on
 * the site, flagged in the menu editor) and its label is returned in `unmatched`.
 */
export async function remapRestoredMenuItems(db: Db, siteId: string, raw: unknown[]): Promise<{ items: StoredMenuItem[]; invalid: number; unmatched: string[] }> {
  const items: StoredMenuItem[] = []
  let invalid = 0
  for (const entry of raw) {
    const parsed = menuItemsSchema.element.safeParse(entry)
    if (parsed.success) items.push(parsed.data)
    else invalid++
  }

  const links = items.flatMap((i): StoredMenuLink[] => [i, ...i.children]).filter(l => l.type !== 'url' && (l.slug || l.contentId))
  const slugs = [...new Set(links.map(l => l.slug).filter((s): s is string => Boolean(s)))]
  const idBySlug = new Map<string, string>()
  for (const part of chunk(slugs, IN_LIST_CHUNK)) {
    const rows = await db.select({ id: contentItems.id, slug: contentItems.slug }).from(contentItems)
      .where(and(eq(contentItems.siteId, siteId), inArray(contentItems.slug, part)))
    for (const r of rows) idBySlug.set(r.slug, r.id)
  }
  // Restoring onto the site the backup came from: an item that was never recreated keeps its id.
  const leftoverIds = [...new Set(links.filter(l => !(l.slug && idBySlug.has(l.slug)) && l.contentId).map(l => l.contentId!))]
  const idsHere = new Set<string>()
  for (const part of chunk(leftoverIds, IN_LIST_CHUNK)) {
    const rows = await db.select({ id: contentItems.id }).from(contentItems)
      .where(and(eq(contentItems.siteId, siteId), inArray(contentItems.id, part)))
    for (const r of rows) idsHere.add(r.id)
  }

  const unmatched: string[] = []
  const remap = <T extends StoredMenuLink>(link: T): T => {
    if (link.type === 'url' || !(link.slug || link.contentId)) return link
    const id = link.slug ? idBySlug.get(link.slug) : undefined
    if (id) return { ...link, type: 'page', contentId: id }
    if (link.contentId && idsHere.has(link.contentId)) return link
    unmatched.push(link.label || link.slug || '(no label)')
    return link
  }
  return { items: items.map(i => ({ ...remap(i), children: i.children.map(remap) })), invalid, unmatched }
}

/** A menu's items for a duplicate: the same links, each with a new id (ids key the editor's rows). */
export function copyMenuItems(items: unknown): unknown[] {
  if (!Array.isArray(items)) return []
  const copy = (link: unknown): unknown => {
    if (!isRecord(link)) return link
    return { ...link, id: ulid(), ...(Array.isArray(link.children) && { children: link.children.map(copy) }) }
  }
  return items.map(copy)
}

/** Statements that free `location` from every other menu on the site for the same language (one menu per place, per language). */
export function freeMenuLocation(db: Db, siteId: string, location: string, exceptId: string, locale: string | null = null) {
  return db.update(menus).set({ location: null }).where(and(eq(menus.siteId, siteId), eq(menus.location, location), locale ? eq(menus.locale, locale) : isNull(menus.locale), ne(menus.id, exceptId)))
}
