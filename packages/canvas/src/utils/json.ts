/**
 * Parses `json` and returns the result, or `fallback` when `json` is falsy or parsing
 * throws — for block props stored as a JSON string (images, list fields, footer link
 * columns, etc.), read by block components and the editor's field renderer.
 */
export function safeJsonParse<T>(json: string | null | undefined, fallback: T): T {
  if (!json) return fallback
  try {
    return JSON.parse(json) as T
  }
  catch {
    return fallback
  }
}

export interface ImageListItem {
  url: string
  alt?: string
  /** Intrinsic pixel dimensions, when known — populated by the media picker from the
   * `media` table's own width/height (see server/utils/image-dimensions.ts); absent for
   * a manually-pasted URL or for media uploaded before that extraction existed. Lets
   * image-rendering code reserve real layout space instead of causing layout shift. */
  width?: number
  height?: number
  /** Optional visible caption (Gallery shows it under the photo and in the lightbox).
   * Seeded from the media library's own caption when picked from there. */
  caption?: string
  /** Camera details from the photo's EXIF ("Canon EOS R5 · 85 mm · f/1.8 · 1/250 s ·
   * ISO 100"). Never stored: the public page API adds it to Gallery images when the block's
   * "Show camera details" is on (server/utils/gallery-camera.ts). */
  camera?: string
  /** The media library's focal point (0–100), for cropped layouts. */
  focalX?: number
  focalY?: number
}

/**
 * Parses a block's `images`-type prop (a JSON string of `{url, alt, width?, height?}`
 * objects) into an array, dropping anything not shaped like a real image entry. Matches
 * the shape filter CanvasBlockGallery.vue and CanvasBlockCarousel.vue each applied inline
 * before this was extracted — unlike `safeJsonParse` alone, callers that need the
 * un-filtered array (e.g. FieldRenderer's editor-side preview) should use
 * `safeJsonParse` directly instead of this.
 */
export function parseImageList(json: string | null | undefined): ImageListItem[] {
  const arr = safeJsonParse<unknown>(json, [])
  if (!Array.isArray(arr)) return []
  return arr.filter((x): x is ImageListItem =>
    typeof x === 'object' && x !== null && typeof (x as ImageListItem).url === 'string',
  )
}

/** Stored shape of an `'image'`-type field going forward — see normalizeImageValue(). */
export interface ImageFieldValue {
  url: string
  width?: number
  height?: number
  /** The media library's focal point (0–100), copied when the image was picked. */
  focalX?: number
  focalY?: number
}

/**
 * Normalizes an `'image'`-type field's stored value, which can be either shape:
 *  - a bare URL string — every block prop stored before this type existed, since the
 *    field used to store nothing but the URL
 *  - `{url, width?, height?}` — written by the media picker (see FieldRenderer.vue's
 *    'image' branch) from here on, carrying real dimensions when the picker has them
 *
 * Centralizing this means every consumer (FieldRenderer's own preview, CanvasBlockImage,
 * CanvasBlockTestimonial) reads one shape regardless of which era a given piece of stored
 * content came from — no migration needed since Canvas block props are opaque JSON.
 */
export function normalizeImageValue(value: unknown): ImageFieldValue {
  if (typeof value === 'string') return { url: value }
  if (value && typeof value === 'object' && typeof (value as ImageFieldValue).url === 'string') {
    const v = value as ImageFieldValue
    return { url: v.url, width: v.width, height: v.height, focalX: v.focalX, focalY: v.focalY }
  }
  return { url: '' }
}
