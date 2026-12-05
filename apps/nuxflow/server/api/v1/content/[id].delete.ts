import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { getContentItemOrThrow } from '../../../utils/content-queries'
import { requireSiteId } from '../../../utils/site-context'
import { parseQuery } from '../../../utils/validate'
import { deleteContentPermanently, moveToTrash, TRASH_DAYS, trashRedirectTarget, type TrashAddressRule } from '../../../utils/content-trash'

const querySchema = z.object({
  // `?permanent=1` deletes for good; otherwise the item goes to the Trash.
  permanent: z.enum(['1', 'true']).optional(),
  // For a live page going to the Trash: send its address to another page (a site path or
  // an http(s) URL) with a 301, or `gone=1` to answer 410 Gone. Neither = a plain 404.
  redirect: trashRedirectTarget.optional(),
  gone: z.enum(['1', 'true']).optional(),
}).refine(q => !(q.redirect && q.gone), 'Choose a redirect or Gone, not both')

/**
 * Moves an item (and an original's translations) to the Trash, where it stays TRASH_DAYS
 * days before the nightly prune deletes it. An item already in the Trash, or `?permanent=1`,
 * is deleted for good.
 */
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const query = parseQuery(event, querySchema)

  const existing = await getContentItemOrThrow(db, siteId, id, 'Not found', { status: true })
  if (query.permanent || existing.status === 'trashed') {
    await deleteContentPermanently(event, db, siteId, id, userId)
    return ok({ deleted: true })
  }
  const addressRule: TrashAddressRule | undefined = query.gone
    ? { statusCode: 410 }
    : query.redirect ? { to: query.redirect, statusCode: 301 } : undefined
  const { ids, redirected } = await moveToTrash(event, db, siteId, id, userId, { addressRule })
  return ok({ trashed: true, ids, days: TRASH_DAYS, redirected })
})
