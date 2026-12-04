// A content item's featured image details (content-editor audit F7): its alt text and
// focal point, kept with the item in `settings.featuredImage` (the image itself is
// `ogImage`). Filled from the media library when the image is picked, editable in the
// editor. Import-free: used by the editor, the server and the public pages.

export interface FeaturedImageMeta {
  /** What the image shows, for screen readers and search engines. Empty = use the library's. */
  alt: string
  /** Focal point, 0–100 from the left / top. Null = the middle. */
  focalX: number | null
  focalY: number | null
}

function percent(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN
  return Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : null
}

/**
 * Reads `settings.featuredImage` leniently: the whole settings object, the featuredImage
 * object itself, or the JSON text SQLite's json_extract() gives for it.
 */
export function parseFeaturedImage(value: unknown): FeaturedImageMeta {
  let v: unknown = value
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v)
    }
    catch {
      v = null
    }
  }
  if (v && typeof v === 'object' && 'featuredImage' in v) v = (v as { featuredImage: unknown }).featuredImage
  const o = v && typeof v === 'object' ? v as Record<string, unknown> : {}
  const focalX = percent(o.focalX)
  const focalY = percent(o.focalY)
  return {
    alt: typeof o.alt === 'string' ? o.alt.trim().slice(0, 500) : '',
    // A point needs both halves.
    focalX: focalX !== null && focalY !== null ? focalX : null,
    focalY: focalX !== null && focalY !== null ? focalY : null,
  }
}

/** The CSS object-position for a cropped featured image, or null for the middle. */
export function featuredImagePosition(meta: FeaturedImageMeta): string | null {
  return meta.focalX === null || meta.focalY === null ? null : `${meta.focalX}% ${meta.focalY}%`
}
