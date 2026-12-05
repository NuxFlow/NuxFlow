/**
 * Automatic share images (SEO audit C3): a 1200×630 picture of a page's title in the
 * site's colour and heading font, for pages with no featured or share image of their own.
 * Served as /_nuxflow/og/<item id>.png?v=<version> (server/routes/_nuxflow/og/[file].get.ts).
 * Import-free: the page API builds the address and the route draws the layout from here.
 */

/** Bump when the layout changes, so social networks fetch the new picture. */
export const SHARE_IMAGE_LAYOUT_VERSION = 1
export const SHARE_IMAGE_WIDTH = 1200
export const SHARE_IMAGE_HEIGHT = 630

/** A short, stable hash of what the picture shows: a new title means a new address. */
export function shareImageVersion(title: string): string {
  // FNV-1a, 32-bit: plenty for telling one title from the next, and sync on both sides.
  let h = 0x811C9DC5
  const text = `${SHARE_IMAGE_LAYOUT_VERSION}|${title}`
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

export function shareImagePath(itemId: string, title: string): string {
  return `/_nuxflow/og/${itemId}.png?v=${shareImageVersion(title)}`
}

export interface ShareImageLook {
  title: string
  siteName: string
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
  props: { style?: Record<string, string | number>; children?: (ShareImageNode | string)[] | ShareImageNode | string }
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
  const fg = look.dark ? '#F8FAFC' : '#0F172A'
  const muted = look.dark ? '#94A3B8' : '#475569'
  const bg = look.dark ? '#0B1120' : '#FFFFFF'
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
            style: { display: 'flex', flexDirection: 'column', justifyContent: 'space-between', flexGrow: 1, padding: '64px 80px 56px' },
            children: [
              { type: 'div', props: { style: { display: 'flex', fontSize: 34, fontWeight: 700, color: accent }, children: look.siteName } },
              { type: 'div', props: { style: { display: 'flex', fontSize: titleFontSize(title), fontWeight: 700, lineHeight: 1.15, color: fg, maxHeight: 400, overflow: 'hidden' }, children: title } },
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
