import { MEDIA_VARIANT_WIDTHS } from '#shared/lib/media-types'

const RASTER_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif'])
const WEBP_QUALITY = 0.82
const JPEG_QUALITY = 0.85

export interface GeneratedImageVariant {
  width: number
  file: File
}

export interface GeneratedVariantsResult {
  width: number
  height: number
  variants: GeneratedImageVariant[]
}

function loadBitmap(blob: Blob): Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void; close: () => void }> {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(blob).then(bmp => ({
      width: bmp.width,
      height: bmp.height,
      draw: (ctx, w, h) => ctx.drawImage(bmp, 0, 0, w, h),
      close: () => bmp.close(),
    }))
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const img = new Image()
    img.onload = () => {
      resolve({
        width: img.naturalWidth,
        height: img.naturalHeight,
        draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
        close: () => URL.revokeObjectURL(url),
      })
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Could not decode image'))
    }
    img.src = url
  })
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob | null> {
  return new Promise(resolve => canvas.toBlob(b => resolve(b), mime, quality))
}

/**
 * Generates smaller WebP variants (`400w`, `960w`, `1600w`) in the browser using `<canvas>`.
 * Skips SVGs, animated GIFs, non-images, any width >= the image's natural width, and any
 * variant that turns out larger than the original file.
 */
export async function generateImageVariants(
  source: File | Blob,
  filename = 'image',
): Promise<GeneratedVariantsResult | null> {
  if (typeof document === 'undefined') return null
  const bareType = (source.type.split(';')[0] ?? '').trim().toLowerCase()
  if (!RASTER_MIMES.has(bareType)) return null

  let decoded: Awaited<ReturnType<typeof loadBitmap>>
  try {
    decoded = await loadBitmap(source)
  } catch {
    return null
  }

  try {
    const { width: natW, height: natH } = decoded
    if (!natW || !natH) return null

    const baseName = filename.replace(/\.[^.]+$/, '') || 'image'
    const variants: GeneratedImageVariant[] = []

    for (const targetW of MEDIA_VARIANT_WIDTHS) {
      if (targetW >= natW) continue
      const targetH = Math.max(1, Math.round((natH / natW) * targetW))
      const canvas = document.createElement('canvas')
      canvas.width = targetW
      canvas.height = targetH
      const ctx = canvas.getContext('2d')
      if (!ctx) continue
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      decoded.draw(ctx, targetW, targetH)

      let blob = await canvasToBlob(canvas, 'image/webp', WEBP_QUALITY)
      if (!blob || blob.type !== 'image/webp') {
        // Fallback to JPEG only for opaque JPEG sources when a browser lacks WebP encoding.
        if (bareType === 'image/jpeg') {
          blob = await canvasToBlob(canvas, 'image/jpeg', JPEG_QUALITY)
        } else {
          blob = null
        }
      }
      if (!blob || blob.size <= 0 || blob.size >= source.size) continue

      const ext = blob.type === 'image/webp' ? 'webp' : 'jpg'
      variants.push({
        width: targetW,
        file: new File([blob], `${baseName}-${targetW}w.${ext}`, { type: blob.type }),
      })
    }

    return { width: natW, height: natH, variants }
  } finally {
    decoded.close()
  }
}

/**
 * Appends `file` plus any browser-generated `variant_<width>` WebP files to `formData`.
 * Never throws on variant generation failure so uploads always proceed.
 */
export async function appendFileWithVariants(formData: FormData, file: File): Promise<void> {
  formData.append('file', file)
  try {
    const generated = await generateImageVariants(file, file.name)
    if (generated) {
      for (const v of generated.variants) {
        formData.append(`variant_${v.width}`, v.file)
      }
    }
  } catch {
    // Best-effort: upload the original even if client-side resizing fails.
  }
}
