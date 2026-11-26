import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import { media, type MediaVariantsMap } from '@nuxflow/db/schema'
import type { Db } from './db'
import type { MediaProvider } from './media-providers/index'
import { bareMimeType } from './media-upload'
import { MEDIA_VARIANT_WIDTHS, type PublicMediaVariantsMap } from '../../shared/lib/media-types'

const ALLOWED_VARIANT_WIDTHS = new Set<number>(MEDIA_VARIANT_WIDTHS)
const ALLOWED_VARIANT_MIMES = new Set(['image/webp', 'image/jpeg'])
const MAX_VARIANT_BYTES = 5 * 1024 * 1024

export interface IncomingVariantFile {
  width: number
  file: File
  mimeType: string
}

/**
 * Extracts validated `variant_<width>` files from a multipart upload FormData.
 * Invalid or oversized entries are ignored on regular uploads so a malformed variant
 * never blocks saving the original file.
 */
export function extractVariantFiles(formData: FormData): IncomingVariantFile[] {
  const out: IncomingVariantFile[] = []
  for (const width of MEDIA_VARIANT_WIDTHS) {
    const raw = formData.get(`variant_${width}`)
    if (!(raw instanceof File) || raw.size <= 0 || raw.size > MAX_VARIANT_BYTES) continue
    const mimeType = bareMimeType(raw.type)
    if (!ALLOWED_VARIANT_MIMES.has(mimeType)) continue
    if (!ALLOWED_VARIANT_WIDTHS.has(width)) continue
    out.push({ width, file: raw, mimeType })
  }
  return out
}

/**
 * Uploads pre-generated responsive variants to storage alongside the original file.
 * Only stored on R2 (Cloudflare Images already generates its own CDN variants, and the
 * `local` D1 fallback must not be bloated with extra base64 copies).
 */
export async function uploadMediaVariants(
  provider: MediaProvider,
  siteId: string,
  baseId: string,
  variantFiles: IncomingVariantFile[],
): Promise<MediaVariantsMap> {
  if (provider.name !== 'r2' || variantFiles.length === 0) return {}

  const uploaded: MediaVariantsMap = {}
  for (const item of variantFiles) {
    const ext = item.mimeType === 'image/webp' ? 'webp' : 'jpg'
    const key = `${siteId}/${baseId}-${item.width}w.${ext}`
    const wrapped = new File([item.file], `${baseId}-${item.width}w.${ext}`, { type: item.mimeType })
    try {
      const { url } = await provider.upload(wrapped, key, siteId)
      uploaded[String(item.width)] = { key, url, size: wrapped.size }
    } catch {
      // Best-effort: if one variant fails, keep the others (or empty) without failing the original upload.
    }
  }
  return uploaded
}

/**
 * Converts a stored `MediaVariantsMap` (`{ "400": { key, url } }`) into the compact
 * public `{ "400": url }` map sent to browsers for `<img srcset>`.
 */
export function toPublicVariants(variants: MediaVariantsMap | null | undefined): Record<string, string> | null {
  if (!variants || typeof variants !== 'object') return null
  const out: Record<string, string> = {}
  let count = 0
  for (const [w, entry] of Object.entries(variants)) {
    if (entry && typeof entry.url === 'string' && entry.url) {
      out[w] = entry.url
      count++
    }
  }
  return count > 0 ? out : null
}

/**
 * Resolves pre-generated responsive variant URLs for a list of image URLs on a site.
 * Returns `{ [originalUrl]: { "400": url400, "960": url960, ... } }` containing only
 * URLs that actually have at least one stored variant.
 */
export async function collectMediaVariants(
  db: Db,
  siteId: string,
  urls: Iterable<string | null | undefined>,
): Promise<PublicMediaVariantsMap> {
  const unique = [...new Set(
    [...urls].filter((u): u is string => typeof u === 'string' && u.length > 0 && !u.startsWith('data:')),
  )]
  if (unique.length === 0) return {}

  const map: PublicMediaVariantsMap = {}
  for (let i = 0; i < unique.length; i += 90) {
    const rows = await db.select({ url: media.url, variants: media.variants })
      .from(media)
      .where(and(
        eq(media.siteId, siteId),
        isNotNull(media.variants),
        inArray(media.url, unique.slice(i, i + 90)),
      ))
    for (const row of rows) {
      const pub = toPublicVariants(row.variants)
      if (pub) map[row.url] = pub
    }
  }
  return map
}

function maybeAddUrl(val: unknown, out: Set<string>): void {
  if (typeof val !== 'string') return
  const s = val.trim()
  if (!s || s.startsWith('data:')) return
  if (s.startsWith('/_nuxflow/media/') || /^https?:\/\//i.test(s)) {
    out.add(s)
  }
}

function collectFromUnknown(value: unknown, out: Set<string>, depth = 0): void {
  if (!value || depth > 8) return
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return
    if (trimmed.startsWith('[')) {
      // JSON-encoded image lists (Gallery, Carousel, Logos)
      try {
        const parsed = JSON.parse(trimmed) as unknown
        collectFromUnknown(parsed, out, depth + 1)
      } catch { /* not JSON */ }
      return
    }
    maybeAddUrl(trimmed, out)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectFromUnknown(item, out, depth + 1)
    return
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>
    if (typeof obj.url === 'string') maybeAddUrl(obj.url, out)
    if (typeof obj.src === 'string') maybeAddUrl(obj.src, out)
    if (typeof obj.image === 'string') maybeAddUrl(obj.image, out)
    if (typeof obj.backgroundImage === 'string') maybeAddUrl(obj.backgroundImage, out)
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'props' || k === 'blocks' || k === 'children' || k === 'images' || k === 'items' || k === 'logos' || k === 'beforeImage' || k === 'afterImage' || k === 'authorAvatar' || k === 'avatar' || k === 'coverImage') {
        collectFromUnknown(v, out, depth + 1)
      }
      else if (v && typeof v === 'object' && 'url' in (v as Record<string, unknown>)) {
        maybeAddUrl((v as Record<string, unknown>).url, out)
      }
    }
  }
}

/**
 * Extracts candidate image URLs from page content (Canvas blocks or HTML) plus any
 * explicit extra URLs (featured image, author avatar, related post thumbnails, etc.).
 */
export function extractImageUrlsFromContent(
  content: unknown,
  extraUrls: Array<string | null | undefined> = [],
): string[] {
  const out = new Set<string>()
  for (const u of extraUrls) maybeAddUrl(u, out)

  if (content && typeof content === 'object') {
    const c = content as { type?: string; blocks?: unknown; html?: unknown }
    if (c.type === 'canvas' && Array.isArray(c.blocks)) {
      collectFromUnknown(c.blocks, out, 0)
    }
    if (typeof c.html === 'string' && c.html.includes('<img')) {
      const imgSrcRe = /<img[^>]+src="([^"]+)"/gi
      let m: RegExpExecArray | null
      while ((m = imgSrcRe.exec(c.html)) !== null) {
        maybeAddUrl(m[1], out)
      }
    }
  }
  return [...out]
}
