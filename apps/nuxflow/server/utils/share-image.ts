import { and, eq, inArray } from 'drizzle-orm'
import { contentItems, siteSettings, sites } from '@nuxflow/db/schema'
import type { Db } from './db'
import { fallbackFontsFor, shareImageVersion, type ShareImageLook } from '../../shared/lib/share-image'
import { SITE_FONTS } from '../../shared/lib/theme-customizer'
import { getSeoSettings } from './seo'
import type { ShareImageFont } from './share-image-render'

/**
 * What an automatic share image shows (SEO audit C3, shared/lib/share-image.ts): the page
 * title, site name and address, in the site's accent colour, light/dark choice and heading
 * font. Only for published, public pages, and only at the current version: any other `v`
 * is a 404, so the address can't be used to make the Worker draw pictures on demand.
 */
export async function loadShareImageLook(db: Db, siteId: string, itemId: string, version: string): Promise<ShareImageLook | null> {
  const [item, site, rows, seo] = await Promise.all([
    db.query.contentItems.findFirst({
      where: and(eq(contentItems.siteId, siteId), eq(contentItems.id, itemId), eq(contentItems.status, 'published'), eq(contentItems.visibility, 'public')),
      columns: { title: true },
    }),
    db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { name: true, domain: true } }),
    db.select({ key: siteSettings.key, value: siteSettings.value }).from(siteSettings)
      .where(and(eq(siteSettings.siteId, siteId), inArray(siteSettings.key, ['theme.primary_color', 'theme.dark_mode', 'theme.font_heading']))),
    getSeoSettings(db, siteId),
  ])
  if (!item || !site || !seo.autoShareImages || shareImageVersion(item.title) !== version) return null
  const setting = (key: string) => {
    const v = rows.find(r => r.key === key)?.value
    return typeof v === 'string' ? v.trim() : ''
  }
  const font = setting('theme.font_heading')
  let host = site.domain
  if (seo.canonicalUrl && URL.canParse(seo.canonicalUrl)) host = new URL(seo.canonicalUrl).hostname
  return {
    title: item.title,
    siteName: site.name,
    host,
    accent: setting('theme.primary_color'),
    dark: setting('theme.dark_mode') === 'dark',
    font: SITE_FONTS.some(f => f.value === font) ? font : 'Inter',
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

/** The heading font (bold), then fallbacks for the scripts in the text. Throws when none loads. */
export async function loadShareImageFonts(look: ShareImageLook, fetcher: typeof fetch = fetch): Promise<ShareImageFont[]> {
  const text = `${look.siteName}${look.title}${look.host}…`
  const families = [look.font, ...fallbackFontsFor(text).filter(f => f !== look.font)]
  const loaded = await Promise.all(families.map(async (family, i): Promise<ShareImageFont | null> => {
    const data = await loadGoogleFont(family, 700, text, fetcher)
    return data ? { name: i === 0 ? 'Heading' : family, data, weight: 700 } : null
  }))
  const fonts = loaded.filter((f): f is ShareImageFont => f !== null)
  if (!fonts.length) throw new Error('No font could be loaded for the share image')
  // satori lays out with the first font named in the style; make sure one is called Heading.
  if (fonts[0]!.name !== 'Heading') fonts[0] = { ...fonts[0]!, name: 'Heading' }
  return fonts
}
