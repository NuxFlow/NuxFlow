// Per-locale translations for site-level strings that live outside content_items:
// site name, tagline, SEO defaults, taxonomy names, and taxonomy term names.
// Stored under `site_settings` key `i18n.translations`. Import-free.

export const SITE_TRANSLATIONS_KEY = 'i18n.translations'

export interface SiteLocaleTranslation {
  siteName?: string
  tagline?: string
  seoTitle?: string
  seoDescription?: string
  /** Keyed by taxonomy slug (e.g. `category`: `Categorías`). */
  taxonomies?: Record<string, string>
  /** Keyed by `${taxonomySlug}:${termSlug}` (e.g. `category:news`: `Noticias`). */
  terms?: Record<string, string>
}

export type SiteTranslations = Record<string, SiteLocaleTranslation>

const LOCALE_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i
const MAX_LOCALES = 30
const MAX_ENTRIES = 500

function cleanStr(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined
}

function cleanMap(raw: unknown, maxVal = 200): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  let count = 0
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_ENTRIES) break
    const key = k.trim().slice(0, 160)
    const val = cleanStr(v, maxVal)
    if (key && val) {
      out[key] = val
      count++
    }
  }
  return count > 0 ? out : undefined
}

/** Leniently parses stored `i18n.translations` JSON; drops invalid locales or blank entries. */
export function parseSiteTranslations(value: unknown): SiteTranslations {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: SiteTranslations = {}
  let localeCount = 0
  for (const [rawLocale, rawEntry] of Object.entries(value as Record<string, unknown>)) {
    if (localeCount >= MAX_LOCALES) break
    const locale = rawLocale.trim().toLowerCase()
    if (!LOCALE_RE.test(locale) || !rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue
    const e = rawEntry as Record<string, unknown>
    const siteName = cleanStr(e.siteName, 120)
    const tagline = cleanStr(e.tagline, 200)
    const seoTitle = cleanStr(e.seoTitle, 200)
    const seoDescription = cleanStr(e.seoDescription, 500)
    const taxonomies = cleanMap(e.taxonomies, 120)
    const terms = cleanMap(e.terms, 120)
    if (siteName || tagline || seoTitle || seoDescription || taxonomies || terms) {
      out[locale] = {
        ...(siteName ? { siteName } : {}),
        ...(tagline ? { tagline } : {}),
        ...(seoTitle ? { seoTitle } : {}),
        ...(seoDescription ? { seoDescription } : {}),
        ...(taxonomies ? { taxonomies } : {}),
        ...(terms ? { terms } : {}),
      }
      localeCount++
    }
  }
  return out
}

export interface TranslatableSiteLike {
  name?: string | null
  tagline?: string | null
  locale?: string | null
  seo?: { title?: string; description?: string } | null
  translations?: SiteTranslations | null
}

function entryFor(site: TranslatableSiteLike | null | undefined, locale?: string | null): SiteLocaleTranslation | null {
  if (!site?.translations || !locale) return null
  const code = locale.trim().toLowerCase()
  if (!code || code === (site.locale || 'en').toLowerCase()) return null
  return site.translations[code] ?? null
}

export function localizeSiteName(site: TranslatableSiteLike | null | undefined, locale?: string | null): string {
  return entryFor(site, locale)?.siteName || site?.name || ''
}

export function localizeSiteTagline(site: TranslatableSiteLike | null | undefined, locale?: string | null): string | null {
  return entryFor(site, locale)?.tagline || site?.tagline || null
}

export function localizeSeoDefaults(site: TranslatableSiteLike | null | undefined, locale?: string | null): { title: string; description: string } {
  const entry = entryFor(site, locale)
  return {
    title: entry?.seoTitle || site?.seo?.title || '',
    description: entry?.seoDescription || site?.seo?.description || '',
  }
}

export function localizeTaxonomyName(
  site: TranslatableSiteLike | null | undefined,
  taxonomySlug: string,
  fallback: string,
  locale?: string | null,
): string {
  return entryFor(site, locale)?.taxonomies?.[taxonomySlug] || fallback
}

export function localizeTermName(
  site: TranslatableSiteLike | null | undefined,
  taxonomySlug: string,
  termSlug: string,
  fallback: string,
  locale?: string | null,
): string {
  return entryFor(site, locale)?.terms?.[`${taxonomySlug}:${termSlug}`] || fallback
}
