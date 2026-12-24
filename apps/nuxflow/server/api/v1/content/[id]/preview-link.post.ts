import { defineEventHandler, getRouterParam } from 'h3'
import { requireSiteId } from '../../../../utils/site-context'
import { useDb } from '../../../../utils/db'
import { assertCanEditContentItem, requireRole } from '../../../../utils/permissions'
import { getContentItemOrThrow } from '../../../../utils/content-queries'
import { issuePreviewLink } from '../../../../utils/preview-link'

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const db = useDb(event)

  const item = await getContentItemOrThrow(db, siteId, id, 'Content not found')
  assertCanEditContentItem(role, userId, item)

  const { url } = await issuePreviewLink(event, db, siteId, item, userId)
  return { url }
})
