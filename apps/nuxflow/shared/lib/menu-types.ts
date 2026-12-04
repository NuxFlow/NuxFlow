// A navigation menu's items, as stored in `menus.items` and served by
// GET /api/public/menus/:location and GET /api/v1/menus/:id. The shape is enforced on save
// by the Zod schema in server/api/v1/menus/[id].patch.ts — change both together.

/**
 * One link: a page on the site (`contentId` + `slug`) or any address (`url`). A top-level item
 * can instead be a `heading`: no address, it only opens the drop-down of links under it.
 */
export interface MenuLink {
  id: string
  label: string
  type: 'page' | 'url' | 'heading'
  url?: string
  /** The linked page's id. Only the menu editor uses it; public menus link by `slug`. */
  contentId?: string
  slug?: string
  /** Public menus only: the linked page's current address (worked out on the server). */
  path?: string
  target: '_self' | '_blank'
  /** Top-level header items only: shown as a button (e.g. "Book now") instead of a plain link. */
  style?: 'link' | 'button'
}

/** Where a menu link goes: a page's current address, or the typed one. */
export function menuLinkHref(item: MenuLink): string {
  if (item.type === 'heading') return ''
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

/** A page link's page as it is now: GET /api/v1/menus/:id `pages`, keyed by content id. */
export interface MenuPageInfo {
  /** Its public address now (follows renames). */
  path: string
  title: string
  status: 'draft' | 'review' | 'published' | 'scheduled' | 'archived'
  visibility: 'public' | 'private' | 'members' | 'password'
}

/** GET /api/v1/menus/:id — the menu plus its page links' pages (a deleted page is absent). */
export interface AdminMenuDetail extends AdminMenu {
  pages: Record<string, MenuPageInfo>
}

/** Why the site hides a page link, in words for the menu editor; null when it's shown. */
export function hiddenPageReason(page: MenuPageInfo | undefined): string | null {
  if (!page) return 'Page deleted — hidden on the site'
  if (page.status !== 'published') return `Hidden until published (${page.status})`
  if (page.visibility !== 'public') return "Hidden — the page isn't public"
  return null
}
