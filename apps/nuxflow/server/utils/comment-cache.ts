import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { contentItems } from '@nuxflow/db/schema'
import type { Db } from './db'
import { purgeContentCache } from './edge-cache'
import { itemPublicPath } from './public-page'

/**
 * A page's approved comments are rendered with it, so the cached page changes whenever one
 * appears, is edited away or is removed. Call after any comment write that touched an
 * approved comment (moderation, delete, an auto-approved new one); others aren't shown.
 */
export async function purgeCommentedPage(event: H3Event, db: Db, siteId: string, itemId: string, touchedApproved: boolean): Promise<void> {
  if (!touchedApproved) return
  const item = await db.query.contentItems.findFirst({
    where: and(eq(contentItems.id, itemId), eq(contentItems.siteId, siteId)),
    columns: { slug: true, status: true, locale: true, sourceItemId: true },
  })
  if (!item || item.status !== 'published') return
  await purgeContentCache(event, { published: true, slugs: [item.slug], extraPaths: [await itemPublicPath(db, siteId, item)] })
}
