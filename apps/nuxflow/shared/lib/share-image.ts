/**
 * Automatic share images (SEO audit C3): a 1200×630 picture of a page's title and one-line
 * description, under the site's logo (or name), in the site's colour and heading font, for
 * pages with no featured or share image of their own.
 * Served as /_nuxflow/og/<item id>.png?v=<version> (server/routes/_nuxflow/og/[file].get.ts).
 * Import-free: the page API builds the address and the route draws the layout from here.
 */

/** Bump when the layout changes, so social networks fetch the new picture. */
export const SHARE_IMAGE_LAYOUT_VERSION = 2
export const SHARE_IMAGE_WIDTH = 1200
export const SHARE_IMAGE_HEIGHT = 630

/**
 * A short, stable hash of what the picture shows: a new title or description means a new
 * address, so social networks fetch the new picture. (A new logo, colour or font redraws
 * the picture at the same address — the site's cache version changes with any setting.)
 */
export function shareImageVersion(title: string, description = ''): string {
  // FNV-1a, 32-bit: plenty for telling one title from the next, and sync on both sides.
  let h = 0x811C9DC5
  const text = description
    ? `${SHARE_IMAGE_LAYOUT_VERSION}|${title}|${description}`
    : `${SHARE_IMAGE_LAYOUT_VERSION}|${title}`
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

export function shareImagePath(itemId: string, title: string, description = ''): string {
  return `/_nuxflow/og/${itemId}.png?v=${shareImageVersion(title, description)}`
}

/** Descriptions past this are cut with an ellipsis (two lines at the picture's size). */
export const SHARE_DESCRIPTION_MAX_CHARS = 140

/**
 * The line under the title: the page's own share description, else its SEO description,
 * else its excerpt — the order the page's description tags use — as one line of plain
 * text. The page API (for the address) and the route (for the picture) both call this, so
 * they agree on the version.
 */
export function shareImageDescription(source: { socialDescription?: unknown, seoDescription?: string | null, excerpt?: string | null }): string {
  const pick = [source.socialDescription, source.seoDescription, source.excerpt]
    .find((v): v is string => typeof v === 'string' && v.trim() !== '')
  if (!pick) return ''
  const text = pick.replace(/\s+/g, ' ').trim()
  const chars = [...text]
  return chars.length > SHARE_DESCRIPTION_MAX_CHARS ? `${chars.slice(0, SHARE_DESCRIPTION_MAX_CHARS - 1).join('').trimEnd()}…` : text
}

/** The site logo as a data: URL with its size, ready for satori. */
export interface ShareImageLogo { src: string, width: number, height: number }

/** The logo is drawn this tall (or narrower, to stay within LOGO_MAX_WIDTH). */
export const LOGO_HEIGHT = 64
const LOGO_MAX_WIDTH = 560

/** The logo's drawn size: LOGO_HEIGHT tall, its own shape, no wider than LOGO_MAX_WIDTH. */
export function logoDrawSize(width: number, height: number): { width: number, height: number } | null {
  if (!(width > 0) || !(height > 0)) return null
  let h = LOGO_HEIGHT
  let w = (width / height) * h
  if (w > LOGO_MAX_WIDTH) {
    w = LOGO_MAX_WIDTH
    h = (height / width) * w
  }
  return { width: Math.round(w), height: Math.round(h) }
}

export interface ShareImageLook {
  title: string
  /** The line under the title (shareImageDescription()); empty for none. */
  description?: string
  siteName: string
  /** The site's logo, shown instead of its name when it loads. */
  logo?: ShareImageLogo | null
  /** Shown at the bottom, e.g. "example.com". */
  host: string
  /** #rrggbb; anything else falls back to indigo. */
  accent: string
  dark: boolean
  font: string
}

/** A satori element: plain objects, no JSX. */
export interface ShareImageNode {
  type: string
  props: {
    style?: Record<string, string | number>
    children?: (ShareImageNode | string)[] | ShareImageNode | string
    /** For type 'img'. */
    src?: string
    width?: number
    height?: number
  }
}

const HEX_RE = /^#[0-9a-f]{6}$/i
const DEFAULT_ACCENT = '#4F46E5'

/** The title's font size: smaller for longer titles so they fit in four lines. */
export function titleFontSize(title: string): number {
  const n = [...title].length
  if (n <= 40) return 76
  if (n <= 70) return 64
  if (n <= 110) return 52
  return 44
}

/** Titles past this are cut with an ellipsis. */
const TITLE_MAX_CHARS = 160

export function shareImageLayout(look: ShareImageLook): ShareImageNode {
  const accent = HEX_RE.test(look.accent) ? look.accent : DEFAULT_ACCENT
  const chars = [...look.title.trim()]
  const title = chars.length > TITLE_MAX_CHARS ? `${chars.slice(0, TITLE_MAX_CHARS - 1).join('').trimEnd()}…` : chars.join('')
  const description = (look.description ?? '').trim()
  const fg = look.dark ? '#F8FAFC' : '#0F172A'
  const muted = look.dark ? '#94A3B8' : '#475569'
  const bg = look.dark ? '#0B1120' : '#FFFFFF'
  const logoSize = look.logo ? logoDrawSize(look.logo.width, look.logo.height) : null

  // Top: the logo when there is one, else the site's name in the accent colour.
  const brand: ShareImageNode = look.logo && logoSize
    ? { type: 'img', props: { src: look.logo.src, width: logoSize.width, height: logoSize.height, style: { width: logoSize.width, height: logoSize.height } } }
    : { type: 'div', props: { style: { display: 'flex', fontSize: 34, fontWeight: 700, color: accent }, children: look.siteName } }

  // Middle: the title, and the description under it. With a description the title gets
  // three lines instead of four, so the two together always fit.
  const titleSize = titleFontSize(title)
  const middle: ShareImageNode[] = [
    { type: 'div', props: { style: { display: 'flex', fontSize: titleSize, fontWeight: 700, lineHeight: 1.15, color: fg, maxHeight: description ? Math.ceil(titleSize * 1.15 * 3) : 400, overflow: 'hidden' }, children: title } },
  ]
  if (description) {
    middle.push({ type: 'div', props: { style: { display: 'flex', marginTop: 22, fontSize: 30, fontWeight: 400, lineHeight: 1.35, color: muted, maxHeight: 82, overflow: 'hidden' }, children: description } })
  }

  return {
    type: 'div',
    props: {
      style: {
        width: SHARE_IMAGE_WIDTH, height: SHARE_IMAGE_HEIGHT, display: 'flex', flexDirection: 'column',
        backgroundColor: bg, fontFamily: 'Heading', position: 'relative',
      },
      children: [
        { type: 'div', props: { style: { width: SHARE_IMAGE_WIDTH, height: 16, backgroundColor: accent } } },
        {
          type: 'div',
          props: {
            style: { display: 'flex', flexDirection: 'column', justifyContent: 'space-between', flexGrow: 1, padding: '56px 80px 52px' },
            children: [
              { type: 'div', props: { style: { display: 'flex', alignItems: 'center', height: LOGO_HEIGHT }, children: brand } },
              { type: 'div', props: { style: { display: 'flex', flexDirection: 'column' }, children: middle } },
              { type: 'div', props: { style: { display: 'flex', fontSize: 28, color: muted }, children: look.host } },
            ],
          },
        },
      ],
    },
  }
}

/**
 * Google Fonts families to fall back on for scripts the heading font may not have, chosen
 * by what the title contains. Noto Sans (Latin, Greek, Cyrillic) always comes after it.
 */
export function fallbackFontsFor(text: string): string[] {
  const fonts = ['Noto Sans']
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) fonts.push('Noto Sans JP')
  if (/\p{Script=Hangul}/u.test(text)) fonts.push('Noto Sans KR')
  if (/\p{Script=Arabic}/u.test(text)) fonts.push('Noto Sans Arabic')
  if (/\p{Script=Hebrew}/u.test(text)) fonts.push('Noto Sans Hebrew')
  if (/\p{Script=Devanagari}/u.test(text)) fonts.push('Noto Sans Devanagari')
  if (/\p{Script=Thai}/u.test(text)) fonts.push('Noto Sans Thai')
  return fonts
}
