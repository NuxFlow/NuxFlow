import { defineEventHandler, getRouterParam } from 'h3'
import { eq } from 'drizzle-orm'
import { users } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { requireAuth, roleAtLeast } from '../../../utils/permissions'
import { getMediaByIdOrThrow } from '../../../utils/resource-queries'
import { requireSiteId } from '../../../utils/site-context'
import { findMediaUsage } from '../../../utils/media-usage'

// One library file, with where it's used on the site (the detail panel's "Used on" list and
// the delete warning) and who uploaded it.
export default defineEventHandler(async (event) => {
  const { userId, role } = await requireAuth(event)
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const file = await getMediaByIdOrThrow(db, siteId, id)
  const [usage, uploader] = await Promise.all([
    findMediaUsage(db, siteId, file),
    file.uploadedBy
      ? db.query.users.findFirst({
          where: eq(users.id, file.uploadedBy),
          columns: { id: true, name: true, ...((roleAtLeast(role, 'admin') || file.uploadedBy === userId) ? { email: true } : {}) },
        })
      : Promise.resolve(null),
  ])
  return { ...file, usage, uploader: uploader ?? null }
})
