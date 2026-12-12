import { getCookie } from 'h3'
import type { H3Event } from 'h3'
import { and, eq, gt } from 'drizzle-orm'
import { contentItems } from '@nuxflow/db/schema'
import type { Db } from './db'
import { itemPublicPath } from './public-page'

// Set by GET /api/preview/:token, read by GET /api/public/pages/:slug.
export const PREVIEW_COOKIE = '__nuxflow_preview'

// Matches the cookie lifetime set in api/preview/[token].get.ts. The token itself stays
// valid for 48h (preview-link.post.ts); the cookie just limits how long one browser keeps
// using it without re-opening the link.
export const PREVIEW_COOKIE_MAX_AGE_SECONDS = 60 * 60

/**
 * The content item this browser's preview cookie unlocks for `slug`, or null. The token
 * must belong to this site, match this exact slug (a token for one draft never exposes a
 * different one), and still be within its expiry. Always reads the primary DB: a token
 * generated seconds ago must work immediately, which a read replica can't guarantee.
 */
export async function findPreviewItem(event: H3Event, db: Db, siteId: string, slug: string, locale?: string | null) {
  const token = getCookie(event, PREVIEW_COOKIE)
  if (!token) return null
  const item = await db.query.contentItems.findFirst({
    where: and(
      eq(contentItems.siteId, siteId),
      eq(contentItems.previewToken, token),
      gt(contentItems.previewTokenExpiresAt, new Date().toISOString()),
    ),
  })
  if (!item) return null
  // Original item: must match the requested slug directly.
  if (!item.sourceItemId) {
    return item.slug === slug ? item : null
  }
  // Translation: served at /{locale}/{sourceSlug}, so verify the locale (when present) and
  // either its own slug or its original's slug match the requested slug.
  if (locale && item.locale && item.locale !== locale) return null
  if (item.slug === slug) return item
  const source = await db.query.contentItems.findFirst({
    where: and(eq(contentItems.id, item.sourceItemId), eq(contentItems.siteId, siteId)),
    columns: { slug: true },
  })
  return source?.slug === slug ? item : null
}

/**
 * The public path this browser's preview cookie opens on this site, or null. Lets a shared
 * preview link show its page while the site is in maintenance (QA BUG-008): showing a
 * client a page before launch is what preview links are for. Only that one page opens.
 */
export async function previewPathForCookie(event: H3Event, db: Db, siteId: string): Promise<string | null> {
  const token = getCookie(event, PREVIEW_COOKIE)
  if (!token) return null
  const item = await db.query.contentItems.findFirst({
    where: and(
      eq(contentItems.siteId, siteId),
      eq(contentItems.previewToken, token),
      gt(contentItems.previewTokenExpiresAt, new Date().toISOString()),
    ),
    columns: { slug: true, locale: true, sourceItemId: true },
  })
  if (!item) return null
  return itemPublicPath(db, siteId, item)
}
