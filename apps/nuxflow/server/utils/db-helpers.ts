import { and, eq, type AnyColumn } from 'drizzle-orm'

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
