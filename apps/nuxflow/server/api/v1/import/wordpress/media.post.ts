import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { ulid } from 'ulid'
import { and, eq } from 'drizzle-orm'
import { media } from '@nuxflow/db/schema'
import { requireRole } from '../../../../utils/permissions'
import { useDb } from '../../../../utils/db'
import { writeAuditLog } from '../../../../utils/audit'
import { getActiveProvider, providerForFile } from '../../../../utils/media-providers/index'
import { checkPlanLimit, planLimitMessage } from '../../../../utils/hosting-plans'
import { isSafeUrl } from '../../../../utils/ssrf'
import { fetchBytesCapped } from '../../../../utils/bounded-fetch'
import { MAX_MEDIA_UPLOAD_BYTES, bareMimeType, isAllowedMediaMimeType } from '../../../../utils/media-upload'
import { extractImageDimensions } from '../../../../utils/image-dimensions'
import { sanitizeSvg } from '../../../../utils/sanitize-css-svg'
import { sha256Hex } from '../../../../utils/buffer'
import { errorMessage } from '../../../../utils/errors'
import { requireSiteId } from '../../../../utils/site-context'

// Small batches: each file is held in memory while it uploads, and the batch runs in
// parallel — a handful of multi-MB images at once stays well inside a Worker's 128 MB.
const bodySchema = z.object({
  importId: z.string().min(1).max(64),
  urls: z.array(z.string().url().max(2048)).min(1).max(5),
  meta: z.record(z.string(), z.object({
    altText: z.string().max(500).nullable().optional(),
    caption: z.string().max(1000).nullable().optional(),
  })).optional(),
})

type MediaResult = { url: string; localUrl: string } | { url: string; error: string }

// WordPress import, step 3: copies a few images from the WordPress site into this site's
// media library and returns old URL → new URL for the browser to rewrite content with.
// Each file's storage key is derived from a hash of its source URL, so a batch retried
// after a dropped connection finds what the first attempt already stored instead of
// uploading a duplicate.
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const db = useDb(event)
  const body = await parseBody(event, bodySchema)
  // 409 storage_required without file storage (the import page checks first).
  const provider = await getActiveProvider(event)

  const results: (MediaResult & { created?: boolean })[] = []
  for (const remoteUrl of body.urls) {
    try {
      // SSRF Prevention: Block local or private IP requests
      if (!isSafeUrl(remoteUrl)) {
        results.push({ url: remoteUrl, error: 'Not a public URL' })
        continue
      }

      const rawName = decodeURIComponentSafe(remoteUrl.split('/').pop()?.split('?')[0] ?? '') || 'image.jpg'
      const ext = (rawName.includes('.') ? rawName.split('.').pop()! : 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10) || 'jpg'
      const hash = (await sha256Hex(remoteUrl)).slice(0, 24)
      const storageKey = `${siteId}/wp-${hash}.${ext}`

      const existing = await db.query.media.findFirst({
        where: and(eq(media.siteId, siteId), eq(media.storageKey, storageKey)),
        columns: { url: true },
      })
      if (existing) {
        results.push({ url: remoteUrl, localUrl: existing.url })
        continue
      }

      // Same rules as a normal upload (media/upload.post.ts → storeMediaFile): the 20 MB cap
      // (read no further than that), the media type allowlist — the type comes from whatever
      // server the export points at, so an HTML page must never be stored as "media" — and
      // SVG, the one image type that can carry script, sanitized before it's stored.
      const fetched = await fetchBytesCapped(remoteUrl, MAX_MEDIA_UPLOAD_BYTES)
      const contentType = bareMimeType(fetched.contentType) || 'image/jpeg'
      if (!isAllowedMediaMimeType(contentType)) {
        results.push({ url: remoteUrl, error: `Unsupported file type: ${contentType}` })
        continue
      }
      const file = contentType === 'image/svg+xml'
        ? new File([sanitizeSvg(new TextDecoder().decode(fetched.bytes))], rawName, { type: contentType })
        : new File([fetched.bytes], rawName, { type: contentType })

      const room = await checkPlanLimit(db, siteId, 'storage', file.size)
      if (!room.allowed) {
        results.push({ url: remoteUrl, error: planLimitMessage('storage', room.max ?? 0) })
        continue
      }
      // A PDF or a big image can't go to Cloudflare Images: R2 takes it instead.
      const target = await providerForFile(event, provider, { type: contentType, size: file.size })
      const { url: localUrl } = await target.upload(file, storageKey, siteId)
      let dimensions: { width: number; height: number } | null = null
      try {
        dimensions = extractImageDimensions(fetched.bytes.buffer.slice(fetched.bytes.byteOffset, fetched.bytes.byteOffset + fetched.bytes.byteLength), contentType)
      } catch { /* best-effort */ }
      const itemMeta = body.meta?.[remoteUrl]
      await db.insert(media).values({
        id: ulid(),
        siteId,
        uploadedBy: userId,
        filename: storageKey,
        originalName: rawName,
        mimeType: contentType,
        size: file.size,
        width: dimensions?.width ?? null,
        height: dimensions?.height ?? null,
        altText: itemMeta?.altText || null,
        caption: itemMeta?.caption || null,
        url: localUrl,
        storageProvider: target.name as 'cloudflare' | 'r2',
        storageKey,
      })
      results.push({ url: remoteUrl, localUrl, created: true })
    } catch (err) {
      results.push({ url: remoteUrl, error: errorMessage(err, 'Upload failed') })
    }
  }

  const created = results.filter(r => r.created).length
  if (created > 0) {
    await writeAuditLog(event, userId, {
      action: 'create',
      resource: 'media',
      resourceId: 'wordpress-import',
      after: { importId: body.importId, uploaded: created },
    })
  }

  return { results: results.map(({ created: _created, ...r }) => r) }
})

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
