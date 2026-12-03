import { defineEventHandler, getRouterParam, readFormData } from 'h3'
import { useDb } from '../../../../../utils/db'
import { requireRole } from '../../../../../utils/permissions'
import { getVideoAssetByIdOrThrow } from '../../../../../utils/resource-queries'
import { requireSiteId } from '../../../../../utils/site-context'
import { streamAccountFor, streamNotConfigured, uploadStreamCaption } from '../../../../../utils/stream'
import { httpError } from '../../../../../utils/response'
import { assertContentLength } from '../../../../../utils/validate'
import { writeAuditLog } from '../../../../../utils/audit'

const MAX_CAPTION_BYTES = 2 * 1024 * 1024
const LANG_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const db = useDb(event)

  const asset = await getVideoAssetByIdOrThrow(db, siteId, id)
  const account = await streamAccountFor(event, asset.streamAccount)
  if (!account) streamNotConfigured()

  assertContentLength(event, MAX_CAPTION_BYTES + 256 * 1024, 'Caption file too large (max 2 MB)')
  const formData = await readFormData(event)
  const language = String(formData.get('language') ?? '').trim().toLowerCase()
  const file = formData.get('file') as File | null

  if (!LANG_RE.test(language)) {
    throw badRequest('Enter a valid language code (for example en, es, fr, de).')
  }
  if (!file) throw badRequest('No WebVTT (.vtt) file provided')
  if (file.size > MAX_CAPTION_BYTES) {
    throw httpError({ status: 413, message: 'Caption file too large (max 2 MB)' })
  }

  const caption = await uploadStreamCaption(account, asset.cloudflareStreamId, language, file)
  await writeAuditLog(event, userId, { action: 'update', resource: 'video_assets', resourceId: id, after: { captionAdded: language } })
  return { caption }
})
