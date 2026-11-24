// Links typed into the editors (the post editor's link box, Canvas text fields): a path on
// the site (/about), a section of a page (#contact), a web address, mailto: or tel:. The same
// rule the menu editor and server/utils/menus.ts use. Import-free.

// Something must follow the scheme: a bare "https://" is an unfinished address.
const LINK_URL_RE = /^(?:\/(?!\/)|#|https?:\/\/\S|mailto:\S|tel:\S)/i

/** Why a typed link can't be used, or null when it's fine (a blank one is fine: no link). */
export function linkUrlProblem(url: string): string | null {
  const v = url.trim()
  if (!v || LINK_URL_RE.test(v)) return null
  return 'Use a site path like /about, a #section, a full https:// address, mailto: or tel:'
}

/** The attributes for a link that opens in a new tab (none when it doesn't). */
export function newTabAttrs(newTab: unknown): { target?: '_blank'; rel?: string } {
  return newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {}
}
