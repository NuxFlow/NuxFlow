import { and, eq, inArray } from 'drizzle-orm'
import { contentItems, siteSettings, sites } from '@nuxflow/db/schema'
import type { Db } from './db'
import { fallbackFontsFor, shareImageDescription, shareImageVersion, type ShareImageLogo, type ShareImageLook } from '../../shared/lib/share-image'
import { bytesToBase64 } from '../../shared/lib/base64'
import { fetchBytesCapped } from './bounded-fetch'
import { getCfBindings } from './cf-env'
import { extractImageDimensions } from './image-dimensions'
import { WORKER_MEDIA_PREFIX, workerMediaKey } from './media-url'
import type { H3Event } from 'h3'
import { SITE_FONTS } from '../../shared/lib/theme-customizer'
import { getSeoSettings } from './seo'
import type { ShareImageFont } from './share-image-render'

/** What loadShareImageLook() finds: the look, plus the logo's address (loaded separately). */
export interface ShareImageSource extends ShareImageLook { logoUrl: string | null }

/**
 * What an automatic share image shows (SEO audit C3, shared/lib/share-image.ts): the page
 * title and its one-line description, the site's logo (or name) and address, in the site's
 * accent colour, light/dark choice and heading font. Only for published, public pages, and only at the current version: any other `v`
 * is a 404, so the address can't be used to make the Worker draw pictures on demand.
 */
export async function loadShareImageLook(db: Db, siteId: string, itemId: string, version: string): Promise<ShareImageSource | null> {
  const [item, site, rows, seo] = await Promise.all([
    db.query.contentItems.findFirst({
      where: and(eq(contentItems.siteId, siteId), eq(contentItems.id, itemId), eq(contentItems.status, 'published'), eq(contentItems.visibility, 'public')),
      columns: { title: true, excerpt: true, seoDescription: true, settings: true },
    }),
    db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { name: true, domain: true } }),
    db.select({ key: siteSettings.key, value: siteSettings.value }).from(siteSettings)
      .where(and(eq(siteSettings.siteId, siteId), inArray(siteSettings.key, ['theme.primary_color', 'theme.dark_mode', 'theme.font_heading', 'appearance.logo_url']))),
    getSeoSettings(db, siteId),
  ])
  if (!item || !site || !seo.autoShareImages) return null
  const description = shareImageDescription({
    socialDescription: (item.settings as Record<string, unknown> | null)?.socialDescription,
    seoDescription: item.seoDescription,
    excerpt: item.excerpt,
  })
  if (shareImageVersion(item.title, description) !== version) return null
  const setting = (key: string) => {
    const v = rows.find(r => r.key === key)?.value
    return typeof v === 'string' ? v.trim() : ''
  }
  const font = setting('theme.font_heading')
  let host = site.domain
  if (seo.canonicalUrl && URL.canParse(seo.canonicalUrl)) host = new URL(seo.canonicalUrl).hostname
  return {
    title: item.title,
    description,
    siteName: site.name,
    host,
    accent: setting('theme.primary_color'),
    dark: setting('theme.dark_mode') === 'dark',
    font: SITE_FONTS.some(f => f.value === font) ? font : 'Inter',
    logoUrl: setting('appearance.logo_url') || null,
  }
}

const LOGO_MAX_BYTES = 2 * 1024 * 1024
const LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'])

function sniffImageType(bytes: Uint8Array): string | null {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) return 'image/png'
  if (bytes[0] === 0xFF && bytes[1] === 0xD8) return 'image/jpeg'
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif'
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45) return 'image/webp'
  const head = new TextDecoder().decode(bytes.subarray(0, 512)).trimStart().toLowerCase()
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml'
  return null
}

/**
 * The site's logo as a data: URL with its size, for satori: read from this site's own
 * storage when it's a Worker-served media URL, else downloaded (SSRF-guarded, 2 MB cap).
 * Null when it can't be read or isn't a picture satori can draw — the image then shows the
 * site's name instead. The type is read from the bytes, never trusted from a header.
 */
export async function loadShareImageLogo(event: H3Event, siteId: string, logoUrl: string, origin: string): Promise<ShareImageLogo | null> {
  try {
    let bytes: Uint8Array | null = null
    const key = workerMediaKey(logoUrl, siteId)
    if (logoUrl.startsWith(WORKER_MEDIA_PREFIX) && !key) return null
    if (key) {
      const object = await getCfBindings(event).r2?.get(key)
      if (!object || object.size > LOGO_MAX_BYTES) return null
      bytes = new Uint8Array(await object.arrayBuffer())
    } else {
      const url = logoUrl.startsWith('/') && !logoUrl.startsWith('//') ? new URL(logoUrl, origin).toString() : logoUrl
      if (!/^https:\/\//i.test(url)) return null
      bytes = (await fetchBytesCapped(url, LOGO_MAX_BYTES, 5000)).bytes
    }
    const type = sniffImageType(bytes)
    if (!type || !LOGO_TYPES.has(type)) return null
    const size = extractImageDimensions(bytes.slice().buffer, type)
    if (!size?.width || !size.height) return null
    return { src: `data:${type};base64,${bytesToBase64(bytes)}`, width: size.width, height: size.height }
  } catch {
    return null
  }
}

const FONT_TIMEOUT_MS = 5000

/**
 * One Google Fonts family cut down to just `text`'s letters (the CSS API's `text=`), as
 * TrueType: with no browser user agent Google answers with TTF, which satori reads (it
 * can't read WOFF2). Null when the family or the network fails.
 */
export async function loadGoogleFont(family: string, weight: 400 | 700, text: string, fetcher: typeof fetch = fetch): Promise<ArrayBuffer | null> {
  try {
    const css = await fetcher(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(family)}:wght@${weight}&text=${encodeURIComponent(text)}`, { signal: AbortSignal.timeout(FONT_TIMEOUT_MS) })
    if (!css.ok) return null
    const url = /src:\s*url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/.exec(await css.text())?.[1]
    if (!url) return null
    const file = await fetcher(url, { signal: AbortSignal.timeout(FONT_TIMEOUT_MS) })
    return file.ok ? await file.arrayBuffer() : null
  } catch {
    return null
  }
}

/**
 * The heading font (bold, plus regular for the description and address when there's a
 * description), then fallbacks for the scripts in the text. Throws when no bold font loads; a missing regular weight just means satori
 * draws the description in the bold one.
 */
export async function loadShareImageFonts(look: ShareImageLook, fetcher: typeof fetch = fetch): Promise<ShareImageFont[]> {
  const description = (look.description ?? '').trim()
  const text = `${look.siteName}${look.title}${look.host}…`
  const allText = `${text}${description}`
  const families = [look.font, ...fallbackFontsFor(allText).filter(f => f !== look.font)]
  const loaded = await Promise.all(families.flatMap(family => {
    const name = family === look.font ? 'Heading' : family
    const bold = loadGoogleFont(family, 700, allText, fetcher).then(data => data ? { name, data, weight: 700 as const } : null)
    const regular = description
      ? loadGoogleFont(family, 400, allText, fetcher).then(data => data ? { name, data, weight: 400 as const } : null)
      : Promise.resolve(null)
    return [bold, regular]
  }))
  const fonts = loaded.filter((f): f is ShareImageFont => f !== null)
  if (!fonts.some(f => f.weight === 700)) throw new Error('No font could be loaded for the share image')
  // satori lays out with the first font named in the style; make sure one is called Heading.
  if (!fonts.some(f => f.name === 'Heading')) {
    const first = fonts[0]!.name
    for (let i = 0; i < fonts.length; i++) if (fonts[i]!.name === first) fonts[i] = { ...fonts[i]!, name: 'Heading' }
  }
  return fonts
}
