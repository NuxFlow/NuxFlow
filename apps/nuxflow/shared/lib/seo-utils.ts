const SQLITE_DATETIME = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/

/**
 * Converts a stored timestamp (SQLite `YYYY-MM-DD HH:MM:SS`, UTC, or ISO) to ISO 8601.
 * Rows written with SQLite's `datetime('now')` lack `T` and `Z`, which sitemaps (`<lastmod>`)
 * and schema.org (`dateModified`) require.
 */
export function toIsoDateTime(value: string | null | undefined): string | undefined {
  if (!value) return undefined
  const m = SQLITE_DATETIME.exec(value)
  if (m) return `${m[1]}T${m[2]}Z`
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
}

/**
 * The public URL path an item is served at. The homepage item (slug `home`) lives at `/`;
 * a translation lives at `/{locale}/{source slug}`, not at its internal stored slug.
 */
export function publicPathForItem(
  item: { slug: string; locale?: string | null; sourceSlug?: string | null },
  defaultLocale: string,
): string {
  if (item.sourceSlug && item.locale && item.locale !== defaultLocale) {
    return item.sourceSlug === 'home' ? `/${item.locale}` : `/${item.locale}/${item.sourceSlug}`
  }
  return item.slug === 'home' ? '/' : `/${item.slug}`
}

/** The public URL path for a locale variant (the site default locale has no prefix). */
export function localePath(locale: string, sourceSlug: string, defaultLocale: string): string {
  return publicPathForItem({ slug: sourceSlug, locale, sourceSlug }, defaultLocale)
}
