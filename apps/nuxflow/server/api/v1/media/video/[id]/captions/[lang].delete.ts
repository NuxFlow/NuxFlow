import { defineEventHandler, getRouterParam } from 'h3'
import { useDb } from '../../../../../../utils/db'
import { requireRole } from '../../../../../../utils/permissions'
import { getVideoAssetByIdOrThrow } from '../../../../../../utils/resource-queries'
import { requireSiteId } from '../../../../../../utils/site-context'
import { deleteStreamCaption, streamAccountFor, streamNotConfigured } from '../../../../../../utils/stream'
import { writeAuditLog } from '../../../../../../utils/audit'

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const lang = getRouterParam(event, 'lang')!
  const db = useDb(event)

  const asset = await getVideoAssetByIdOrThrow(db, siteId, id)
  const account = await streamAccountFor(event, asset.streamAccount)
  if (!account) streamNotConfigured()

  await deleteStreamCaption(account, asset.cloudflareStreamId, lang)
  await writeAuditLog(event, userId, { action: 'update', resource: 'video_assets', resourceId: id, after: { captionRemoved: lang } })
  return noContent(event)
})
