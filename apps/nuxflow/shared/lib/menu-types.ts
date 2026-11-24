// A navigation menu's items, as stored in `menus.items` and served by
// GET /api/public/menus/:location and GET /api/v1/menus/:id. The shape is enforced on save
// by the Zod schema in server/api/v1/menus/[id].patch.ts — change both together.

/** One link: a page on the site (`contentId` + `slug`) or any address (`url`). */
export interface MenuLink {
  id: string
  label: string
  type: 'page' | 'url'
  url?: string
  /** The linked page's id. Only the menu editor uses it; public menus link by `slug`. */
  contentId?: string
  slug?: string
  /** Public menus only: the linked page's current address (worked out on the server). */
  path?: string
  target: '_self' | '_blank'
}

/** Where a menu link goes: a page's current address, or the typed one. */
export function menuLinkHref(item: MenuLink): string {
  if (item.type === 'url') return item.url || '/'
  if (item.path) return item.path
  return !item.slug || item.slug === 'home' ? '/' : `/${item.slug}`
}

/** A top-level menu item: a link with an optional dropdown of links under it. */
export interface MenuItem extends MenuLink {
  children: MenuLink[]
}

/** A menu as Admin → Navigation lists and opens it: GET /api/v1/menus (`menus`) and
 * GET /api/v1/menus/:id. `items` is the column as stored, normalized by the editor. */
export interface AdminMenu {
  id: string
  name: string
  location: string | null
  /** The language it's for; null = the site's own (and any language without its own menu). */
  locale: string | null
  items: unknown[]
  updatedAt: string
}
