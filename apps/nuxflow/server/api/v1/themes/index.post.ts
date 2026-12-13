import { defineEventHandler, getHeader, readMultipartFormData } from 'h3'
import { z } from 'zod'
import { requireRoleOrApiKey } from '../../../utils/permissions'
import { writeAuditLog } from '../../../utils/audit'
import { waitUntil } from '../../../utils/cf-env'
import { putThemeCSS, putThemeDemo } from '../../../utils/cf-theme-kv'
import { themes, media } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { useDb } from '../../../utils/db'
import { unzipSync } from 'fflate'
import { getActiveProvider } from '../../../utils/media-providers/index'
import { assertWithinPlan } from '../../../utils/hosting-plans'
import type { NuxFlowBackup } from '../../../utils/backup'
import type { ThemeDemoSummary, ThemeUploadResult } from '../../../../shared/lib/theme-types'
import { assertContentLength } from '../../../utils/validate'
import { validateZipArchive } from '../../../utils/zip-validate'
import { isHttpError } from '../../../utils/errors'
import { purgeAllPublicPages } from '../../../utils/edge-cache'
import { requireSiteId } from '../../../utils/site-context'
import { extractImageDimensions } from '../../../utils/image-dimensions'

const MAX_ZIP_BYTES = 50 * 1024 * 1024 // 50 MB
const IMAGE_EXT = /\.(?:jpg|jpeg|png|webp|gif|svg|avif|ico)$/i

const MIME_MAP: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  gif: 'image/gif', svg: 'image/svg+xml', avif: 'image/avif', ico: 'image/x-icon',
}

const cssBodySchema = z.object({
  name: z.string().max(200).default(''),
  version: z.string().max(50).optional(),
  css: z.string().default(''),
})

function parseDemoSummary(backup: NuxFlowBackup): ThemeDemoSummary {
  return {
    pages: backup.content?.filter(c => c.typeSlug === 'page').length ?? 0,
    posts: backup.content?.filter(c => c.typeSlug === 'post').length ?? 0,
    menus: backup.menus?.length ?? 0,
    forms: backup.forms?.length ?? 0,
  }
}

export default defineEventHandler(async (event) => {
  const { userId } = await requireRoleOrApiKey(event, 'admin', 'manage:themes')
  const db = useDb(event)
  const siteId = requireSiteId(event)

  const contentType = getHeader(event, 'content-type') ?? ''
  const isMultipart = contentType.includes('multipart/form-data')

  let name = ''
  let version = '1.0.0'
  let css: string
  let demoJson: string | null = null
  let thumbnailUrl: string | null = null
  const failedImages: string[] = []

  if (isMultipart) {
    assertContentLength(event, MAX_ZIP_BYTES + 1024 * 1024, 'Theme zip exceeds 50 MB limit')
    const formData = await readMultipartFormData(event)
    if (!formData) throw badRequest('No form data')

    const fileField = formData.find(f => f.name === 'file')

    if (fileField?.filename?.endsWith('.zip')) {
      // ── Zip theme package ─────────────────────────────────────────────────
      if (fileField.data.byteLength > MAX_ZIP_BYTES) {
        throw httpError({ status: 413, message: 'Theme zip exceeds 50 MB limit' })
      }

      // Robustly validate the ZIP archive for Zip Slip (path traversal) and Zip Bomb (uncompressed size)
      validateZipArchive(fileField.data, MAX_ZIP_BYTES)

      let rawFiles: Record<string, Uint8Array>
      try {
        rawFiles = unzipSync(fileField.data, {
          filter: (entry) => {
            const p = entry.name.replace(/\\/g, '/')
            return p === 'theme.css' || p === 'theme.json' || p === 'demo.json' || IMAGE_EXT.test(p)
          },
        })
      } catch (e: unknown) {
        if (isHttpError(e)) throw e
        throw badRequest('Invalid zip file')
      }

      // Normalize zip entry paths to forward-slashes to support Windows-packaged ZIP archives
      const files = Object.fromEntries(
        Object.entries(rawFiles).map(([path, data]) => [path.replace(/\\/g, '/'), data])
      )

      const cssFile = files['theme.css']
      if (!cssFile) throw badRequest('theme.css not found in zip')
      css = new TextDecoder().decode(cssFile)

      const metaFile = files['theme.json']
      let metaThumbnailPath: string | null = null
      if (metaFile) {
        try {
          const meta = JSON.parse(new TextDecoder().decode(metaFile)) as { name?: string; version?: string; thumbnail?: string }
          name = meta.name?.trim() || ''
          version = meta.version?.trim() || '1.0.0'
          if (typeof meta.thumbnail === 'string' && meta.thumbnail.trim()) metaThumbnailPath = meta.thumbnail.trim()
        } catch { /* use defaults */ }
      }

      if (files['demo.json']) {
        try {
          demoJson = new TextDecoder().decode(files['demo.json'])
          JSON.parse(demoJson) // validate
        } catch {
          demoJson = null
        }
      }

      if (!name) {
        name = (fileField.filename ?? 'Uploaded Theme').replace(/\.zip$/i, '').replace(/[-_]/g, ' ')
      }

      // Optional theme preview thumbnail in the zip (preview.jpg/png/webp, thumbnail.*, or theme.json thumbnail)
      const thumbCandidates = [
        ...(metaThumbnailPath ? [metaThumbnailPath.replace(/^\/+/, '')] : []),
        'preview.jpg', 'preview.jpeg', 'preview.png', 'preview.webp',
        'thumbnail.jpg', 'thumbnail.jpeg', 'thumbnail.png', 'thumbnail.webp',
      ]
      const thumbZipPath = thumbCandidates.find(p => files[p] && IMAGE_EXT.test(p))
      if (thumbZipPath && files[thumbZipPath]) {
        try {
          const provider = await getActiveProvider(event)
          const filename = thumbZipPath.split('/').pop()!
          const ext = filename.split('.').pop()?.toLowerCase() ?? 'jpg'
          const mimeType = MIME_MAP[ext] ?? 'image/jpeg'
          const storageKey = `${siteId}/themes/${ulid()}/${filename}`
          const thumbData = files[thumbZipPath]!
          const thumbFile = new File([new Uint8Array(thumbData)], filename, { type: mimeType })
          await assertWithinPlan(event, 'storage', thumbFile.size)
          const { url } = await provider.upload(thumbFile, storageKey, siteId)
          thumbnailUrl = url
        }
        catch {
          // Thumbnail is optional — don't fail theme install if storage isn't configured.
        }
      }

      // ── Upload images and rewrite demo.json references ────────────────────
      const imageEntries = Object.entries(files).filter(
        ([path]) => path.startsWith('images/') && IMAGE_EXT.test(path),
      )

      if (imageEntries.length > 0 && demoJson) {
        // A bundle with images needs file storage: 409 storage_required before anything
        // is saved, rather than a theme whose demo content shows broken images.
        const provider = await getActiveProvider(event)
        const themeImageId = ulid() // stable prefix so all theme images share a folder

        for (const [zipPath, imageData] of imageEntries) {
          const filename = zipPath.split('/').pop()!
          const ext = filename.split('.').pop()?.toLowerCase() ?? 'bin'
          const mimeType = MIME_MAP[ext] ?? 'application/octet-stream'
          const storageKey = `${siteId}/themes/${themeImageId}/${filename}`

          try {
            const imageFile = new File([new Uint8Array(imageData)], filename, { type: mimeType })
            await assertWithinPlan(event, 'storage', imageFile.size)
            const { url } = await provider.upload(imageFile, storageKey, siteId)

            // Rewrite all occurrences of the relative path in demo.json
            demoJson = demoJson.replaceAll(zipPath, url)

            // Add to media library so it's visible/manageable — with its size, which share
            // tags (og:image:width/height) and layout-shift-free <img>s read from the row.
            const dims = extractImageDimensions(new Uint8Array(imageData).buffer, mimeType)
            await db.insert(media).values({
              id: ulid(),
              siteId,
              uploadedBy: userId,
              filename: storageKey,
              originalName: filename,
              mimeType,
              size: imageData.byteLength,
              width: dims?.width ?? null,
              height: dims?.height ?? null,
              url,
              storageProvider: provider.name as 'cloudflare' | 'r2',
              storageKey,
            })
          } catch {
            // Demo content will reference the raw zip-relative path and show a
            // broken image — surfaced to the caller via failedImages rather than
            // silently swallowed (a full storage allowance, or a provider error).
            failedImages.push(filename)
          }
        }
      }
    } else {
      const get = (n: string) => formData.find(f => f.name === n)
      name = get('name') ? new TextDecoder().decode(get('name')!.data) : ''
      version = get('version') ? new TextDecoder().decode(get('version')!.data) : '1.0.0'
      css = get('css') ? new TextDecoder().decode(get('css')!.data) : ''
    }
  } else {
    const body = await parseBody(event, cssBodySchema)
    name = body.name.trim()
    version = body.version?.trim() || '1.0.0'
    css = body.css.trim()
  }

  if (!name) throw badRequest('Theme name is required')
  if (name.length > 200) throw badRequest('Theme name is too long (200 characters at most)')
  if (version.length > 50) throw badRequest('Theme version is too long (50 characters at most)')
  if (!css) throw badRequest('theme.css is required')

  const id = ulid()
  await putThemeCSS(event, siteId, id, css)
  if (demoJson) await putThemeDemo(event, siteId, id, demoJson)

  const hasDemoContent = demoJson !== null
  const themeSettings: Record<string, unknown> = {
    ...(hasDemoContent ? { hasDemoContent: true } : {}),
    ...(thumbnailUrl ? { thumbnail: thumbnailUrl } : {}),
  }
  await db.insert(themes).values({
    id, siteId,
    packageName: `@dynamic/theme-${id}`,
    name, version,
    isActive: false,
    hasCss: true,
    settings: Object.keys(themeSettings).length ? themeSettings : undefined,
  })

  const anyActive = await db.query.themes.findFirst({
    where: and(eq(themes.siteId, siteId), eq(themes.isActive, true)),
    columns: { id: true },
  })
  if (!anyActive) {
    await db.update(themes).set({ isActive: true }).where(and(eq(themes.id, id), eq(themes.siteId, siteId)))
    // Matches activate.post.ts's own purge — this path activates a theme too (as the
    // first one on a site with none active yet), just as a side effect of upload rather
    // than an explicit activate call. Lowest-impact of the three activation paths that
    // needed this (a fresh/empty site typically has nothing cached yet), but kept for
    // consistency with every other place that changes which theme is active.
    waitUntil(event, purgeAllPublicPages(event, siteId).catch((err) => {
      console.error('[themes] Failed to purge page cache after theme upload activation:', err)
    }))
  }

  const demoSummary = hasDemoContent
    ? parseDemoSummary(JSON.parse(demoJson!) as NuxFlowBackup)
    : null

  await writeAuditLog(event, userId, { action: 'create', resource: 'theme', resourceId: id, after: { name, version } })

  return { success: true, id, hasDemoContent, demoSummary, failedImages } satisfies ThemeUploadResult
})
