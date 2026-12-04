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
  /** An icon shown before the label: one of MENU_ICONS (a Lucide name). */
  icon?: MenuIcon
  /** Addresses only: tells search engines not to vouch for the link (paid or untrusted). */
  rel?: MenuLinkRel
  /** Shown only to these visitors (absent = everyone). Tidiness, never access control. */
  show?: MenuAudience
}

/**
 * The icons a menu item can show. A fixed list, so the site never asks for an icon it doesn't
 * ship: nuxt.config.ts bundles exactly these (`icon.clientBundle.icons`), the save rules accept
 * only these, and the menu editor offers them.
 */
export const MENU_ICONS = [
  'house', 'phone', 'mail', 'map-pin', 'calendar', 'clock', 'message-circle', 'globe',
  'shopping-cart', 'shopping-bag', 'gift', 'ticket', 'download', 'search',
  'user', 'users', 'log-in', 'info', 'circle-help', 'settings',
  'book-open', 'newspaper', 'file-text', 'image', 'camera', 'video', 'music',
  'heart', 'star', 'sparkles', 'briefcase', 'building-2', 'graduation-cap', 'stethoscope',
  'utensils', 'coffee', 'bed', 'leaf', 'paw-print', 'dumbbell',
] as const
export type MenuIcon = typeof MENU_ICONS[number]

export const MENU_LINK_RELS = ['nofollow', 'sponsored'] as const
export type MenuLinkRel = typeof MENU_LINK_RELS[number]

/**
 * Who an item can be limited to. Decided in the browser after the page loads (pages are cached
 * for everyone), so it only tidies the menu: the page a hidden link points to stays reachable.
 */
export const MENU_AUDIENCES = ['signed-in', 'signed-out', 'members'] as const
export type MenuAudience = typeof MENU_AUDIENCES[number]

/** Who's looking: null while not known yet (server render, before the page has loaded). */
export interface MenuVisitor {
  signedIn: boolean
  /** An active (or trialing) membership on this site. */
  member: boolean
}

function shownTo(link: MenuLink, visitor: MenuVisitor | null): boolean {
  if (!link.show) return true
  if (!visitor) return false
  if (link.show === 'signed-in') return visitor.signedIn
  if (link.show === 'signed-out') return !visitor.signedIn
  return visitor.member
}

/**
 * A menu as this visitor sees it: items limited to other visitors left out (all of them while
 * the visitor isn't known, so the server render and the browser's first render agree), and a
 * heading left with no links under it dropped.
 */
export function menuForVisitor(items: MenuItem[], visitor: MenuVisitor | null): MenuItem[] {
  return items
    .filter(i => shownTo(i, visitor))
    .map(i => ({ ...i, children: (i.children ?? []).filter(c => shownTo(c, visitor)) }))
    .filter(i => !(i.type === 'heading' && i.children.length === 0))
}

/** Whether any item or link is limited to members (only then is membership looked up). */
export function menuNeedsMembership(items: MenuItem[]): boolean {
  return items.some(i => i.show === 'members' || (i.children ?? []).some(c => c.show === 'members'))
}

export function isMenuIcon(value: unknown): value is MenuIcon {
  return typeof value === 'string' && (MENU_ICONS as readonly string[]).includes(value)
}

/**
 * The `rel` for a menu link: its nofollow/sponsored choice (addresses only), plus
 * noopener/noreferrer for a new tab — NuxtLink only adds those itself when `rel` is unset.
 */
export function menuLinkRel(item: MenuLink): string | undefined {
  const parts: string[] = []
  if (item.type === 'url' && item.rel && (MENU_LINK_RELS as readonly string[]).includes(item.rel)) parts.push(item.rel)
  if (!parts.length) return undefined
  if (item.target === '_blank') parts.push('noopener', 'noreferrer')
  return parts.join(' ')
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
  status: 'draft' | 'review' | 'published' | 'scheduled' | 'archived' | 'trashed'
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
