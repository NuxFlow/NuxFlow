import { and, eq, or, sql, type AnyColumn, type SQL } from 'drizzle-orm'

/**
 * D1 caps a statement at 100 bound parameters (libSQL, used by the tests, allows 32,766,
 * so tests never notice). Split any `inArray()` list that can grow with the site into
 * chunks of this size with `chunk()` (`shared/lib/array.ts`), or use a subquery.
 */
export const IN_LIST_CHUNK = 90

/**
 * WHERE clause scoping a row by its own id plus the current site — the shape every
 * per-resource mutation route needs for its update()/delete() call, after an
 * `*OrThrow` lookup (see resource-queries.ts / content-queries.ts) already confirmed
 * the same two columns match.
 */
export function scopedById(idColumn: AnyColumn, id: string, siteIdColumn: AnyColumn, siteId: string) {
  return and(eq(idColumn, id), eq(siteIdColumn, siteId))
}

/**
 * A LIKE pattern matching `text` anywhere, with %, _ and \ typed by a person matched
 * literally. Use with `ESCAPE '\'` — or, simpler, use `containsText()`.
 */
export function likeContainsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, ch => `\\${ch}`)}%`
}

/** `col LIKE '%text%' ESCAPE '\'` for one column or SQL expression (case-insensitive for ASCII). */
export function likeContains(column: AnyColumn | SQL, text: string): SQL {
  return sql`${column} LIKE ${likeContainsPattern(text)} ESCAPE '\\'`
}

/**
 * A search box: true when any of the columns contains `text` (literal, no wildcards).
 * Undefined for blank text, so it can go straight into `and(...)`.
 */
export function containsText(columns: (AnyColumn | SQL)[], text: string | null | undefined): SQL | undefined {
  const t = text?.trim()
  if (!t) return undefined
  return or(...columns.map(c => likeContains(c, t)))
}
