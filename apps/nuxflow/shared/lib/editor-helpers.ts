// Pure helpers shared between the prose editor UI and the TipTap HTML renderer.

export type ImageSize = 'sm' | 'md' | 'lg' | 'full'
export type ImageAlign = 'left' | 'center' | 'right'
export type TextAlignment = 'left' | 'center' | 'right'

export const VALID_IMAGE_SIZES = new Set<ImageSize>(['sm', 'md', 'lg', 'full'])
export const VALID_IMAGE_ALIGNS = new Set<ImageAlign>(['left', 'center', 'right'])
export const VALID_TEXT_ALIGNMENTS = new Set<TextAlignment>(['left', 'center', 'right'])

// Generic auto-generated filenames from clipboards / cameras that make poor alt text.
const GENERIC_IMAGE_NAME_RE = /^(?:image|img|photo|picture|screen\s*shot|pasted|clipboard|dsc|pxl|mvimg|untitled|capture)[\s_-]*\d*$/i

/**
 * Derive a sensible default alt text from an uploaded/pasted image filename.
 * Strips the file extension, turns hyphens/underscores into spaces, and falls back
 * to `'Pasted image'` for empty or generic clipboard names (e.g. `image.png`).
 */
export function deriveImageAltText(filename: string | null | undefined, fallback = 'Pasted image'): string {
  const raw = (filename ?? '').trim()
  if (!raw) return fallback
  const base = raw
    .replace(/^.*[/\\]/, '')
    .replace(/\.[a-z0-9]{1,8}$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!base || GENERIC_IMAGE_NAME_RE.test(base)) return fallback
  return base.charAt(0).toUpperCase() + base.slice(1)
}

export interface WordCountStats {
  words: number
  characters: number
  readingMinutes: number
}

const WORDS_PER_MINUTE = 200

/** Count words, characters, and estimated reading time (at 200 wpm) for plain text. */
export function countWordsAndReadingTime(text: string): WordCountStats {
  const trimmed = text.trim()
  const characters = text.length
  if (!trimmed) return { words: 0, characters, readingMinutes: 0 }
  const words = trimmed.split(/\s+/).filter(Boolean).length
  const readingMinutes = Math.max(1, Math.ceil(words / WORDS_PER_MINUTE))
  return { words, characters, readingMinutes }
}

/**
 * Allow only `https://` URLs for third-party embeds, rejecting localhost / private IPs
 * and non-HTTPS schemes.
 */
export function isSafeEmbedUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false
  const value = raw.trim()
  if (!value) return false
  try {
    const u = new URL(value)
    if (u.protocol !== 'https:') return false
    const host = u.hostname.toLowerCase()
    if (
      host === 'localhost'
      || host === '127.0.0.1'
      || host === '::1'
      || host.endsWith('.local')
      || /^10\./.test(host)
      || /^192\.168\./.test(host)
      || /^172\.(?:1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false
    }
    return Boolean(host && host.includes('.'))
  }
  catch {
    return false
  }
}

export function clampEmbedHeight(value: unknown, fallback = 400): number {
  const n = Math.round(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(Math.max(n, 120), 1200)
}
