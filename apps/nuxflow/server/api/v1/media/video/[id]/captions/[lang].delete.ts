import { defineEventHandler, getRouterParam } from 'h3'
import { useDb } from '../../../../../../utils/db'
import { requireRole } from '../../../../../../utils/permissions'
import { getVideoAssetByIdOrThrow } from '../../../../../../utils/resource-queries'
import { requireSiteId } from '../../../../../../utils/site-context'
import { deleteStreamCaption, streamAccountFor, streamNotConfigured } from '../../../../../../utils/stream'

export default defineEventHandler(async (event) => {
  await requireRole(event, 'editor')
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const lang = getRouterParam(event, 'lang')!
  const db = useDb(event)

  const asset = await getVideoAssetByIdOrThrow(db, siteId, id)
  const account = await streamAccountFor(event, asset.streamAccount)
  if (!account) streamNotConfigured()

  await deleteStreamCaption(account, asset.cloudflareStreamId, lang)
  return noContent(event)
})
