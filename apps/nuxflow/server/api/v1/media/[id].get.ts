import { useDb } from '../../../utils/db'
import { requireAuth } from '../../../utils/permissions'
import { getMediaByIdOrThrow } from '../../../utils/resource-queries'
import { requireSiteId } from '../../../utils/site-context'
import { findMediaUsage } from '../../../utils/media-usage'

// One library file, with where it's used on the site (the detail panel's "Used on" list and
// the delete warning).
export default defineEventHandler(async (event) => {
  await requireAuth(event)
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const file = await getMediaByIdOrThrow(db, siteId, id)
  return { ...file, usage: await findMediaUsage(db, siteId, file) }
})
