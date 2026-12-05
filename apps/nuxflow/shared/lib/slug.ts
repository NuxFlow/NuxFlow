// Shared by the server (server/utils/taxonomy.ts re-exports it) and the browser (the
// WordPress import works out term slugs client-side).

/**
 * URL-safe slug from a display name. Accented Latin letters are folded to their base
 * letter (Café → cafe) so common names don't collapse to an empty slug; a name with no
 * Latin letters or digits at all still returns '' and the caller must ask for a slug.
 */
export function slugify(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100)
}

// A content slug is the page's address: lowercase letters (any script, so a Japanese or
// Greek slug from a WordPress import works), digits and single dashes — no spaces, capitals
// or slashes. It also can't be one of the app's own first path segments. Checked by the
// server (contentSlugProblem() in server/utils/taxonomy.ts) whenever a slug is set or changed.
const CONTENT_SLUG_RE = /^[\p{Ll}\p{Lo}\p{Lm}\p{N}]+(?:-[\p{Ll}\p{Lo}\p{Lm}\p{N}]+)*$/u
const RESERVED_CONTENT_SLUGS = new Set([
  'admin', 'api', 'blog', 'search', 'account', 'login', 'register', 'forgot-password', 'reset-password',
  'setup', 'authorize', '_nuxflow', 'cdn-cgi', 'index', 'checkout', 'booking', 'appointment', 'rsvp', 'mailing-list', 'invitation',
])

/** Why `slug` isn't a usable content address by its shape alone, or null. */
export function contentSlugShapeProblem(slug: string): string | null {
  if (!CONTENT_SLUG_RE.test(slug)) return 'Use lowercase letters, numbers and single dashes in the address (no spaces, capitals or slashes)'
  if (RESERVED_CONTENT_SLUGS.has(slug)) return `"${slug}" is used by a built-in page — choose a different address`
  return null
}

/**
 * A slug that arrived from elsewhere (a WordPress export's percent-encoded `post_name`) made
 * into a valid content address, or '' when nothing usable is left (the caller falls back).
 */
export function normalizeContentSlug(raw: string): string {
  let s = raw
  try {
    s = decodeURIComponent(raw)
  }
  catch {
    // Not valid percent-encoding: use it as it is.
  }
  s = s.normalize('NFC').toLowerCase().replace(/[^\p{Ll}\p{Lo}\p{Lm}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 200).replace(/-+$/, '')
  return s && !contentSlugShapeProblem(s) ? s : ''
}
