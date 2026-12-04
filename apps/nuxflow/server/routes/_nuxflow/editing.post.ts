import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { useDb } from '../../utils/db'
import { requireSiteId } from '../../utils/site-context'
import { requireRole } from '../../utils/permissions'
import { isForeignOriginRequest } from '../../utils/csrf'
import { forbidden } from '../../utils/response'
import { getContentItemOrThrow } from '../../utils/content-queries'
import { markEditing, othersEditing, stopEditing, type EditingPerson } from '../../utils/content-presence'

/**
 * The content editor's heartbeat (content-editor audit F4, server/utils/content-presence.ts):
 * `here` says "I have this open" and answers with whoever else has; `leave` is sent when
 * the editor closes. Not under /api (one more typed API address trips TS2589), so the CSRF
 * middleware doesn't cover it and cross-site requests are refused here.
 */
const bodySchema = z.object({
  action: z.enum(['here', 'leave']),
  item: z.string().min(1).max(64),
})

export default defineEventHandler(async (event): Promise<{ others: EditingPerson[] }> => {
  if (isForeignOriginRequest(event)) forbidden('This can only be used on this site')
  const siteId = requireSiteId(event)
  const { userId } = await requireRole(event, 'author')
  const body = await parseBody(event, bodySchema)
  const db = useDb(event)
  // The item must be this site's (a 404 otherwise), so a row never names another site's item.
  await getContentItemOrThrow(db, siteId, body.item, 'Not found', { id: true })
  if (body.action === 'leave') {
    await stopEditing(db, siteId, body.item, userId)
    return { others: [] }
  }
  await markEditing(db, siteId, body.item, userId)
  return { others: await othersEditing(db, siteId, body.item, userId) }
})
