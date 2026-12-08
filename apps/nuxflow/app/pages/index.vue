<script setup lang="ts">
import type { PublicPage } from '#shared/lib/public-page-types'

// `cookie` is forwarded so a draft-preview cookie (api/preview/[token].get.ts) reaches the
// page API during SSR — same as PublicContentPage.
const { data: page, error: pageError } = await useFetch<PublicPage>('/api/public/pages/home', {
  headers: useRequestHeaders(['host', 'cookie']),
})
// A members-only (402) or password-protected (401) homepage: the same paywall / password
// screen as any other page, rendered by PublicContentPage. Only a missing homepage (404)
// gets the "nothing here yet" page below.
const homepageGated = computed(() => [401, 402].includes(getErrorStatus(pageError.value) ?? 0))
const { data: site } = await usePublicSite()

const hasCustomContent = computed(() =>
  page.value !== null && page.value?.content !== null && page.value?.content !== undefined,
)

const isCanvasPage = computed(() => {
  const c = page.value?.content
  return typeof c === 'object' && c !== null && (c as { type: string }).type === 'canvas'
})

// Language switcher (SiteHeader) — same shared state PublicContentPage fills.
const activeLocalesState = useActiveLocales()
watch(page, (val) => {
  activeLocalesState.value = val?.availableLocales || []
}, { immediate: true })
// Leaving for a page with no translations (the blog, search) mustn't keep these languages.
onBeforeUnmount(() => { activeLocalesState.value = [] })

// Homepage title, used as written (it bypasses the "Page | Site" template): the homepage
// item's own SEO title, else the site-wide default title (Admin → SEO), else the site name.
const seo = computed(() => site.value?.seo)
const siteName = computed(() => site.value?.name ?? '')
const canonicalBase = computed(() => site.value?.canonicalBase ?? '')
const homeTitle = computed(() => page.value?.seoTitle || seo.value?.title || siteName.value || 'NuxFlow')
const homeDesc = computed(() => page.value?.seoDescription || seo.value?.description || page.value?.excerpt || '')
const homeUrl = computed(() => page.value?.canonicalUrl || (canonicalBase.value ? `${canonicalBase.value}/` : ''))
const requestOrigin = useRequestURL().origin
const homeImage = computed(() => absolutize(page.value?.ogImage, requestOrigin) || seo.value?.ogImage || undefined)

useHead({
  title: computed(() => (homepageGated.value ? undefined : homeTitle.value)),
  titleTemplate: null,
  link: computed(() => {
    if (homepageGated.value) return []
    const links: HeadLink[] = []
    if (homeUrl.value) links.push({ rel: 'canonical' as const, href: homeUrl.value })
    const alternates = page.value?.alternates ?? []
    if (alternates.length > 1 && canonicalBase.value) {
      for (const a of alternates) links.push({ rel: 'alternate' as const, hreflang: a.locale, href: `${canonicalBase.value}${a.path}` })
      links.push({ rel: 'alternate' as const, hreflang: 'x-default', href: `${canonicalBase.value}/` })
    }
    if (seo.value?.markdownEnabled && page.value) links.push({ rel: 'alternate' as const, type: 'text/markdown', href: '/index.md' })
    return links
  }),
  script: computed(() => {
    if (homepageGated.value || !homeUrl.value) return []
    return buildPageJsonLd({
      title: homeTitle.value,
      description: homeDesc.value,
      url: homeUrl.value,
      image: homeImage.value,
      locale: page.value?.locale ?? site.value?.locale ?? undefined,
      publishedAt: page.value?.publishedAt,
      updatedAt: page.value?.updatedAt,
      content: page.value?.content,
      isHome: true,
      videos: page.value?.videos,
    }, { name: siteName.value, base: canonicalBase.value }).map(schema => ({ type: 'application/ld+json', innerHTML: JSON.stringify(schema) }))
  }),
})

useSeoMeta({
  description: computed(() => (homepageGated.value ? undefined : homeDesc.value)),
  robots: computed(() => (homepageGated.value ? 'noindex,nofollow' : robotsWithImagePreview(page.value?.robots))),
  ogTitle: homeTitle,
  ogDescription: homeDesc,
  ogType: 'website',
  ogUrl: homeUrl,
  ogImage: homeImage,
  ogImageAlt: computed(() => (page.value?.ogImage ? page.value.ogImageAlt || undefined : undefined)),
  ogImageWidth: computed(() => (page.value?.ogImage ? page.value.ogImageWidth || undefined : undefined)),
  ogImageHeight: computed(() => (page.value?.ogImage ? page.value.ogImageHeight || undefined : undefined)),
  ogLocale: computed(() => ogLocale(page.value?.locale ?? site.value?.locale)),
  twitterCard: computed(() => (homeImage.value ? 'summary_large_image' : 'summary')),
  twitterTitle: homeTitle,
  twitterDescription: homeDesc,
  twitterImage: homeImage,
})

</script>

<template>
  <PublicContentPage v-if="homepageGated" slug-path="home" />
  <NuxBlock v-else-if="hasCustomContent && isCanvasPage" :content="page!.content" />
  <div v-else-if="hasCustomContent" class="max-w-4xl mx-auto px-6 py-12">
    <h1 class="text-4xl font-bold text-gray-900 dark:text-white mb-8">
      {{ page!.title }}
    </h1>
    <NuxBlock :content="page!.content" />
  </div>
  <div v-else class="min-h-[60vh] flex items-center justify-center px-6 py-24">
    <div class="max-w-md text-center space-y-4">
      <h1 class="text-3xl font-bold text-gray-900 dark:text-white">{{ siteName || 'Welcome' }}</h1>
      <p class="text-gray-500 dark:text-gray-400">
        {{ pageError && getErrorStatus(pageError) !== 404 ? "This page couldn't be loaded. Please try again in a moment." : 'Nothing has been published here yet. Check back soon.' }}
      </p>
      <p class="text-sm">
        <NuxtLink to="/admin" class="text-gray-400 hover:text-primary-500 underline">Site owner? Sign in to add your homepage</NuxtLink>
      </p>
    </div>
  </div>
</template>
