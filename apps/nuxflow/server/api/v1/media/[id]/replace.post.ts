import { defineEventHandler, getHeader, getRouterParam, readFormData } from 'h3'
import { ulid } from 'ulid'
import { media } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { requireRole, roleAtLeast } from '../../../../utils/permissions'
import { getMediaByIdOrThrow } from '../../../../utils/resource-queries'
import { requireSiteId } from '../../../../utils/site-context'
import { scopedById } from '../../../../utils/db-helpers'
import { buildAuditLogInsert, batchWithAudit } from '../../../../utils/audit'
import { cloudflareImagesAccepts, findStoredMediaProvider, getActiveProvider } from '../../../../utils/media-providers/index'
import { bareMimeType, isAllowedMediaMimeType, MAX_MEDIA_UPLOAD_BYTES } from '../../../../utils/media-upload'
import { assertWithinPlan } from '../../../../utils/hosting-plans'
import { extractExif } from '../../../../utils/exif'
import { extractImageDimensions } from '../../../../utils/image-dimensions'
import { sanitizeSvg } from '../../../../utils/sanitize-css-svg'
import { isHttpError, mediaErrorMessage } from '../../../../utils/errors'
import { httpError } from '../../../../utils/response'
import { isDemoMode } from '../../../../utils/demo-mode'
import { rewriteReferences } from '../../../../utils/media-migration'
import { purgeAllPublicPages, purgeContentCache } from '../../../../utils/edge-cache'
import { extractVariantFiles, uploadMediaVariants } from '../../../../utils/media-variants'
import { isSiteStorageKey } from '../../../../utils/media-providers/storage-delete'

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const db = useDb(event)

  const contentLength = Number(getHeader(event, 'content-length') ?? 0)
  if (contentLength > MAX_MEDIA_UPLOAD_BYTES + 6 * 1024 * 1024) {
    throw httpError({ status: 413, message: 'File too large (max 20 MB)' })
  }

  const existing = await getMediaByIdOrThrow(db, siteId, id)
  if (!roleAtLeast(role, 'editor') && existing.uploadedBy !== userId) {
    forbidden('Only an editor can replace files someone else uploaded')
  }

  let provider = await getActiveProvider(event)
  const formData = await readFormData(event)
  const file = formData.get('file') as File | null
  if (!file) throw badRequest('No file provided')
  if (file.size > MAX_MEDIA_UPLOAD_BYTES) throw httpError({ status: 413, message: 'File too large (max 20 MB)' })

  const mimeType = bareMimeType(file.type)
  if (!isAllowedMediaMimeType(mimeType)) {
    throw httpError({ status: 415, message: `Unsupported file type: ${mimeType || 'unknown'}` })
  }
  if (provider.name === 'cloudflare' && !cloudflareImagesAccepts({ type: mimeType, size: file.size })) {
    provider = await getActiveProvider(event, { type: mimeType, size: file.size })
  }
  if (isDemoMode(event) && !mimeType.startsWith('image/')) {
    throw httpError({ status: 415, message: 'The live demo accepts images only.' })
  }

  const rawExt = file.name.split('.').pop() ?? ''
  const ext = /^[a-z0-9]{1,10}$/i.test(rawExt) ? rawExt : 'bin'
  const newBaseId = ulid()
  const newStorageKey = `${siteId}/${newBaseId}.${ext}`

  const uploadFile = mimeType === 'image/svg+xml'
    ? new File([sanitizeSvg(await file.text())], file.name, { type: mimeType })
    : new File([file], file.name, { type: mimeType })

  const variantFiles = extractVariantFiles(formData)
  const variantBytes = variantFiles.reduce((sum, v) => sum + v.file.size, 0)
  const sizeDelta = Math.max(0, uploadFile.size + variantBytes - existing.size)
  if (sizeDelta > 0) await assertWithinPlan(event, 'storage', sizeDelta)

  let url: string
  try {
    ;({ url } = await provider.upload(uploadFile, newStorageKey, siteId))
  } catch (err) {
    if (isHttpError(err)) throw err
    throw httpError({ status: 502, message: mediaErrorMessage(err) })
  }

  const uploadedVariants = variantFiles.length
    ? await uploadMediaVariants(provider, siteId, newBaseId, variantFiles)
    : {}
  const variantsValue = Object.keys(uploadedVariants).length > 0 ? uploadedVariants : null

  let metadata: Record<string, unknown> | null = null
  let dimensions: { width: number; height: number } | null = null
  const needsBytes = mimeType === 'image/jpeg' || mimeType === 'image/tiff' || mimeType === 'image/png' || mimeType === 'image/gif' || mimeType === 'image/webp' || mimeType === 'image/avif' || mimeType === 'image/svg+xml'
  if (needsBytes) {
    try {
      const buf = mimeType === 'image/svg+xml'
        ? await file.arrayBuffer()
        : await file.slice(0, 131_072).arrayBuffer()
      if (mimeType === 'image/jpeg' || mimeType === 'image/tiff') {
        try {
          const exif = extractExif(buf)
          if (exif) metadata = { exif }
        } catch { /* best-effort */ }
      }
      try { dimensions = extractImageDimensions(buf, mimeType) } catch { /* best-effort */ }
    } catch { /* best-effort */ }
  }

  const updateSet = {
    filename: newStorageKey,
    originalName: file.name || existing.originalName,
    mimeType,
    size: uploadFile.size,
    width: dimensions?.width ?? null,
    height: dimensions?.height ?? null,
    url,
    storageProvider: provider.name as 'cloudflare' | 'local' | 'r2',
    storageKey: newStorageKey,
    variants: variantsValue,
    metadata,
  }

  const mediaUpdate = db.update(media)
    .set(updateSet)
    .where(scopedById(media.id, id, media.siteId, siteId))

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'update',
    resource: 'media',
    resourceId: id,
    before: { url: existing.url, storageKey: existing.storageKey, mimeType: existing.mimeType, size: existing.size },
    after: { url, storageKey: newStorageKey, mimeType, size: uploadFile.size, replaced: true },
  })

  try {
    await batchWithAudit(db, [mediaUpdate], auditInsert)
  } catch (err) {
    await provider.delete(newStorageKey).catch(() => {})
    for (const v of Object.values(uploadedVariants)) {
      await provider.delete(v.key).catch(() => {})
    }
    throw err
  }

  // Rewrite references across content, revisions, menus, themes, and settings so existing
  // pages immediately point at the replacement file.
  if (existing.url && existing.url !== url) {
    const rewritten = await rewriteReferences(event, siteId, existing.url, url).catch(() => null)
    if (rewritten?.summary.touchedSettings) {
      await purgeAllPublicPages(event, siteId).catch(() => {})
    }
    else if (rewritten?.summary.contentSlugs.length) {
      await purgeContentCache(event, { slugs: rewritten.summary.contentSlugs }).catch(() => {})
    }
  }

  // Best-effort cleanup of the old stored blob and any old responsive variants.
  if (existing.storageKey && existing.storageKey !== newStorageKey) {
    try {
      const oldProvider = await findStoredMediaProvider(event, existing.storageProvider)
      await oldProvider?.delete(existing.storageKey)
      if (oldProvider && existing.variants) {
        for (const oldVar of Object.values(existing.variants)) {
          if (oldVar?.key && isSiteStorageKey(siteId, oldVar.key)) {
            await oldProvider.delete(oldVar.key).catch(() => {})
          }
        }
      }
    } catch { /* best-effort */ }
  }

  return { id, url, width: dimensions?.width ?? null, height: dimensions?.height ?? null, size: uploadFile.size, mimeType, originalName: updateSet.originalName, variants: variantsValue }
})
