import type { PublicSite } from '#shared/lib/public-site-types'
import { publicText, type PublicTextKey } from '#shared/lib/public-text'

/**
 * The language of the public page being shown: a translation's (/es/…, when `es` is a
 * language the site has content in), else the site's own. Shared by the page's <html lang>,
 * the menus (each language can have its own) and dates.
 */
export function usePageLocale() {
  const route = useRoute()
  // The site's languages come with the site's own data (fetched first, in app.vue), so this
  // is known while the header renders — before the page's own data arrives.
  const { data: site } = useNuxtData<PublicSite>('nuxflow-public-site')
  return computed(() => {
    const first = route.path.split('/')[1] ?? ''
    if (first && site.value?.locales?.includes(first) && first !== site.value.locale) return first
    return site.value?.locale || 'en'
  })
}

/** The `?locale=` a public menu fetch sends: only when the page isn't in the site's own language. */
export function useMenuLocaleQuery() {
  const pageLocale = usePageLocale()
  const { data: site } = useNuxtData<PublicSite>('nuxflow-public-site')
  return computed(() => (pageLocale.value !== (site.value?.locale || 'en') ? { locale: pageLocale.value } : {}))
}

/**
 * NuxFlow's own words on public pages (shared/lib/public-text.ts) in the page's language:
 * `t('readMore')`, `t('minRead', { n: 4 })`. Pass a locale to use another (the blog list
 * is in the site's own language).
 */
export function usePublicText(locale?: MaybeRefOrGetter<string | null | undefined>) {
  const pageLocale = usePageLocale()
  const lang = computed(() => toValue(locale) ?? pageLocale.value)
  return {
    lang,
    t: (key: PublicTextKey, vars?: Record<string, string | number>) => publicText(lang.value, key, vars),
  }
}
