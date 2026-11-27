import { defineEventHandler, getRouterParam } from 'h3'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { getThemeByIdOrThrow } from '../../../../utils/resource-queries'
import { requireSiteId } from '../../../../utils/site-context'

export default defineEventHandler(async (event) => {
  await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  await getThemeByIdOrThrow(db, siteId, id, 'Theme not found', { id: true, packageName: true })

  // The real access control lives in server/middleware/06.theme-preview.ts, which
  // only honors `__theme_id` for an authenticated admin (or higher) of this
  // site — this endpoint itself already required that via requireRole above,
  // so the URL just needs to carry the theme id, not a bearer-style secret.
  // Relative, so it opens on whichever domain the admin is using (a build-time site URL
  // pointed every site of a multi-site install at the same host).
  const previewUrl = `/?__theme_id=${encodeURIComponent(id)}`

  return { previewUrl }
})
