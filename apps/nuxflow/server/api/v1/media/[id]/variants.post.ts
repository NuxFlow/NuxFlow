import { defineEventHandler, getHeader, getRouterParam, readFormData } from 'h3'
import { media, type MediaVariantsMap } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { requireRole, roleAtLeast } from '../../../../utils/permissions'
import { getMediaByIdOrThrow } from '../../../../utils/resource-queries'
import { requireSiteId } from '../../../../utils/site-context'
import { scopedById } from '../../../../utils/db-helpers'
import { findStoredMediaProvider } from '../../../../utils/media-providers/index'
import { isSiteStorageKey } from '../../../../utils/media-providers/storage-delete'
import { assertWithinPlan } from '../../../../utils/hosting-plans'
import { extractVariantFiles, uploadMediaVariants } from '../../../../utils/media-variants'
import { MAX_MEDIA_UPLOAD_BYTES } from '../../../../utils/media-upload'
import { httpError } from '../../../../utils/response'
import { buildAuditLogInsert, batchWithAudit } from '../../../../utils/audit'

/**
 * Attaches browser-generated responsive WebP variants to an existing R2 media row.
 * Used by the Media Library's "Generate image sizes" backfill tool.
 * Sending `none=1` with no files records `variants: {}` (e.g. an image <= 400px wide
 * that needs no smaller sizes) so it won't be re-queued on future runs.
 */
export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const db = useDb(event)

  const contentLength = Number(getHeader(event, 'content-length') ?? 0)
  if (contentLength > MAX_MEDIA_UPLOAD_BYTES) {
    throw httpError({ status: 413, message: 'Payload too large' })
  }

  const existing = await getMediaByIdOrThrow(db, siteId, id)
  if (!roleAtLeast(role, 'editor') && existing.uploadedBy !== userId) {
    forbidden('Only an editor can update variants for files someone else uploaded')
  }
  if (existing.storageProvider !== 'r2') {
    throw badRequest('Pre-generated variants are only supported for R2-stored images')
  }

  const formData = await readFormData(event)
  const markNone = formData.get('none') === '1'
  const rawWidth = Number(formData.get('width') ?? 0)
  const rawHeight = Number(formData.get('height') ?? 0)
  const variantFiles = extractVariantFiles(formData)

  if (!markNone && variantFiles.length === 0) {
    throw badRequest('No valid variant files provided')
  }

  const provider = await findStoredMediaProvider(event, 'r2')
  if (!provider) {
    throw httpError({ status: 409, message: 'R2 storage is not configured for this site' })
  }

  const totalBytes = variantFiles.reduce((sum, v) => sum + v.file.size, 0)
  if (totalBytes > 0) await assertWithinPlan(event, 'storage', totalBytes)

  const uploaded: MediaVariantsMap = markNone
    ? {}
    : await uploadMediaVariants(provider, siteId, existing.id, variantFiles)

  const updateSet: {
    variants: MediaVariantsMap
    variantBytes: number
    width?: number
    height?: number
  } = { variants: uploaded, variantBytes: markNone ? 0 : totalBytes }

  if (!existing.width && Number.isInteger(rawWidth) && rawWidth > 0 && rawWidth <= 30_000) {
    updateSet.width = rawWidth
  }
  if (!existing.height && Number.isInteger(rawHeight) && rawHeight > 0 && rawHeight <= 30_000) {
    updateSet.height = rawHeight
  }

  await batchWithAudit(db, [db.update(media)
    .set(updateSet)
    .where(scopedById(media.id, id, media.siteId, siteId))], buildAuditLogInsert(event, userId, {
    action: 'update',
    resource: 'media',
    resourceId: id,
    after: { variants: Object.keys(uploaded), variantBytes: updateSet.variantBytes },
  }))

  // Clean up any previously stored variant keys that were replaced.
  const newKeys = new Set(Object.values(uploaded).map(v => v.key))
  if (existing.variants) {
    for (const old of Object.values(existing.variants)) {
      if (old?.key && !newKeys.has(old.key) && isSiteStorageKey(siteId, old.key)) {
        await provider.delete(old.key).catch(() => {})
      }
    }
  }

  return { id, variants: uploaded }
})
