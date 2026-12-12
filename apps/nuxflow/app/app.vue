<script setup lang="ts">
import { businessContextKey, imageTransformsEnabledKey } from '@nuxflow/canvas'

const { data: siteInfo } = usePublicSite()

// Provided once at the app root and inject()ed by every NuxImage.vue instance — see
// image-transforms.ts's own doc comment for why this can't be each image's own fetch.
provide(imageTransformsEnabledKey, computed(() => siteInfo.value?.imageTransformsEnabled ?? false))
// Settings → Business, for the Opening Hours block — same reason: SSR and hydration need it
// without each block fetching on its own.
provide(businessContextKey, computed(() => ({
  info: siteInfo.value?.business ?? null,
  siteName: siteInfo.value?.name ?? '',
  timeZone: siteInfo.value?.timezone || 'UTC',
  locale: siteInfo.value?.locale || 'en',
})))

const route = useRoute()
const isAdminRoute = computed(() => route.path === '/admin' || route.path.startsWith('/admin/'))
// The language of the page shown: a translation's (/es/…, a code one of its versions uses),
// else the site's own.
const activeLocales = useActiveLocales()
const pageLocale = computed(() => {
  const first = route.path.split('/')[1] ?? ''
  if (first && activeLocales.value.some(l => l.locale === first)) return first
  return siteInfo.value?.locale || 'en'
})
const RTL_LANGUAGES = new Set(['ar', 'he', 'fa', 'ur'])
const seo = computed(() => siteInfo.value?.seo)

useHead({
  // "Page title | Site name": search results cut titles at about 60 characters and weigh
  // the first words most, so the page's own title leads (QA GAP-019; was site first).
  // A page whose title already is the site name (or a page that opts out with
  // `titleTemplate: null`, like the homepage) isn't doubled up.
  titleTemplate: (title) => {
    const name = siteInfo.value?.name
    if (!title) return name ?? ''
    if (!name || title === name || title.startsWith(`${name} | `) || title.endsWith(` | ${name}`)) return title
    return `${title} | ${name}`
  },
  htmlAttrs: {
    lang: pageLocale,
    // Arabic, Hebrew, Persian and Urdu read right to left.
    dir: computed(() => (RTL_LANGUAGES.has(pageLocale.value.split('-')[0]!) && !isAdminRoute.value ? 'rtl' : undefined)),
  },
  // A site's own favicon (Settings → Appearance), else NuxFlow's (public/): only one set,
  // so a browser never picks NuxFlow's over the site's.
  link: computed(() => {
    const url = siteInfo.value?.faviconUrl
    if (!url) {
      return [
        { rel: 'icon', href: '/favicon.ico', sizes: '32x32' },
        { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
        { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
      ]
    }
    const type = url.endsWith('.svg') ? 'image/svg+xml'
      : url.endsWith('.ico') ? 'image/x-icon'
      : 'image/png'
    return [{ rel: 'icon', type, href: url }]
  }),
  // Search engine ownership verification (Admin → SEO → Social & verification).
  meta: computed(() => {
    const v = seo.value?.verification
    if (!v || isAdminRoute.value) return []
    return [
      v.google && { name: 'google-site-verification', content: v.google },
      v.bing && { name: 'msvalidate.01', content: v.bing },
      v.yandex && { name: 'yandex-verification', content: v.yandex },
      v.pinterest && { name: 'p:domain_verify', content: v.pinterest },
    ].filter((m): m is { name: string; content: string } => Boolean(m))
  }),
})

// Site-wide defaults every public page inherits unless it sets its own (pages register
// their meta after this component, so theirs win).
useSeoMeta({
  description: computed(() => (isAdminRoute.value ? undefined : seo.value?.description || undefined)),
  ogSiteName: computed(() => siteInfo.value?.name || undefined),
  ogImage: computed(() => (isAdminRoute.value ? undefined : seo.value?.ogImage || undefined)),
  twitterSite: computed(() => (seo.value?.twitterHandle ? `@${seo.value.twitterHandle}` : undefined)),
  // Indexable pages may show their pictures large in Google Discover and image results
  // (robotsWithImagePreview() does the same for pages that set their own robots value).
  robots: computed(() => (isAdminRoute.value || seo.value?.noindex ? 'noindex,nofollow' : 'max-image-preview:large')),
})
</script>

<template>
  <!-- UApp is Nuxt UI v4's root: it renders the toast viewport (every useToast() call
       in the admin) and the tooltip provider. Without it toasts never show. -->
  <UApp>
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </UApp>
</template>
