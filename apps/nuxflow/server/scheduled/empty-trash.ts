import { useDb } from '../utils/db'
import { getFallbackEnv } from '../utils/cf-env'
import { createSystemEvent } from '../utils/system-event'
import { getContentItem } from '../utils/content-queries'
import { deleteContentPermanently, expiredTrash } from '../utils/content-trash'
import type { ScheduledCloudflareContext } from './publish-scheduled'

/**
 * Deletes for good what has been in the Trash longer than TRASH_DAYS (content-trash.ts),
 * through the same path as "Delete for good". An item that can't go yet (paid bookings to
 * come, downloads still running) stays in the Trash and is tried again the next night.
 */
export const emptyExpiredTrash = async (cloudflare?: ScheduledCloudflareContext) => {
  const db = useDb()
  const env = cloudflare?.env ?? getFallbackEnv()
  let deleted = 0
  let kept = 0
  for (const row of await expiredTrash(db)) {
    // Already gone with its original (translations go with the item they translate).
    if (!await getContentItem(db, row.siteId, row.id, { id: true })) continue
    const event = createSystemEvent({ env, ctx: cloudflare?.context, siteId: row.siteId })
    try {
      await deleteContentPermanently(event, db, row.siteId, row.id, null)
      deleted++
    }
    catch (err) {
      kept++
      console.warn(`[empty-trash] kept ${row.id} (site ${row.siteId}):`, (err as Error).message)
    }
  }
  return { deleted, kept }
}
