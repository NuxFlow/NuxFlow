<script setup lang="ts">
import { localBusinessJsonLd, siteClock } from '@nuxflow/canvas/business'

const route = useRoute()

// Deduped with PublicSiteHeader's identical fetch — no extra request.
const { data: site } = await usePublicSite()

// NuxFlow's own words (the skip link) in the page's language.
const { t: skipText } = usePublicText()
const canonicalBase = computed(() => site.value?.canonicalBase ?? '')
const siteName = computed(() => site.value?.name ?? '')
const requestOrigin = useRequestURL().origin
const logoUrl = computed(() => absolutize(site.value?.logoUrl, requestOrigin) ?? '')

// ── Layout regions (structural theming) ──────────────────────────────────────
// A dynamic plugin can register a block (same registry as Canvas blocks — see
// useBlockRegistry.ts) and be designated via Admin → Themes → Layout regions
// to own the header/footer chrome, going beyond what theme CSS alone can
// restyle. Unset, or the designated block isn't resolvable, and the built-in
// header/footer render exactly as before — this is purely additive.
const headerBlockId = computed(() => site.value?.headerBlockId ?? null)
const footerBlockId = computed(() => site.value?.footerBlockId ?? null)
const { resolve } = useBlockRegistry()

useHead({
  link: computed(() => {
    // `as const` on each `rel`/`type` keeps them as literal types (matching a specific
    // member of @unhead/vue's Link discriminated union — AlternateFeedLink, CanonicalLink,
    // etc.) through the conditional array below. Without it, combining these via a
    // ternary/spread widens `rel` to plain `string`, which no longer matches anything in
    // the union (GenericLink is deliberately excluded from it — see unhead's own docs on
    // `defineLink()` — so there's no permissive fallback for a widened `rel` here).
    const feedLinks = [
      // Named after the site: feed readers show this title when someone subscribes.
      { rel: 'alternate' as const, type: 'application/rss+xml' as const, title: siteName.value || 'RSS Feed', href: '/feed.xml' },
      { rel: 'alternate' as const, type: 'application/atom+xml' as const, title: siteName.value ? `${siteName.value} (Atom)` : 'Atom Feed', href: '/atom.xml' },
      ...(site.value?.podcast ? [{ rel: 'alternate' as const, type: 'application/rss+xml' as const, title: site.value.podcast.title || 'Podcast', href: site.value.podcast.feedUrl }] : []),
      ...(site.value?.faviconUrl ? [{ rel: 'apple-touch-icon' as const, href: site.value.faviconUrl }] : []),
    ]
    // Default canonical for routes that don't set their own (blog index, archives,
    // search). Paginated listings keep their ?page=N — Google indexes each page of a
    // listing separately, and canonicalizing page 2+ to page 1 hides the items listed there.
    // Trailing slashes are dropped so /blog/ and /blog share one canonical.
    const pageNum = Number(route.query.page)
    const path = route.path.length > 1 ? route.path.replace(/\/+$/, '') : route.path
    const href = `${canonicalBase.value}${path}${Number.isInteger(pageNum) && pageNum > 1 ? `?page=${pageNum}` : ''}`
    return canonicalBase.value
      ? [...feedLinks, { rel: 'canonical' as const, href }]
      : feedLinks
  }),
  script: computed(() => {
    if (!siteName.value || !canonicalBase.value) return []
    return [
      {
        type: 'application/ld+json',
        innerHTML: JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'Organization',
          '@id': `${canonicalBase.value}/#organization`,
          name: siteName.value,
          url: canonicalBase.value,
          ...(logoUrl.value ? { logo: logoUrl.value } : {}),
          // Settings → Business: the organization becomes a LocalBusiness (or a subtype —
          // Restaurant, Plumber…) with its address, phone and opening hours, for Google's
          // local results and AI assistants answering "is it open now?".
          ...(site.value?.business ? localBusinessJsonLd(site.value.business, siteClock(new Date(), site.value.timezone || 'UTC').date) : {}),
          // Social profiles (Admin → SEO → Social & verification) — how search engines and
          // AI assistants tie this site to its accounts elsewhere.
          ...(site.value?.seo?.socialProfiles?.length ? { sameAs: site.value.seo.socialProfiles } : {}),
        }),
      },
      {
        type: 'application/ld+json',
        innerHTML: JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'WebSite',
          '@id': `${canonicalBase.value}/#website`,
          name: siteName.value,
          url: canonicalBase.value,
          ...(site.value?.seo?.description || site.value?.tagline ? { description: site.value?.seo?.description || site.value?.tagline } : {}),
          inLanguage: site.value?.locale || 'en',
          publisher: { '@id': `${canonicalBase.value}/#organization` },
          potentialAction: {
            '@type': 'SearchAction',
            target: {
              '@type': 'EntryPoint',
              urlTemplate: `${canonicalBase.value}/search?q={search_term_string}`,
            },
            'query-input': 'required name=search_term_string',
          },
        }),
      },
    ]
  }),
})
</script>

<template>
  <div class="mesh-bg min-h-screen flex flex-col">
    <!-- For keyboard and screen-reader users: past the header and menu, straight to the page. -->
    <a href="#main-content" class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:px-4 focus:py-2 focus:rounded-lg focus:bg-white focus:text-gray-900 focus:shadow-lg focus:ring-2 focus:ring-primary-500">{{ skipText('skipToContent') }}</a>
    <MaintenanceBanner v-if="site?.maintenanceMode" sticky />
    <template v-if="headerBlockId">
      <component :is="resolve(headerBlockId)" v-if="resolve(headerBlockId)" />
      <ClientOnly v-else>
        <component :is="resolve(headerBlockId)" v-if="resolve(headerBlockId)" />
        <!-- The plugin is gone or off: the built-in one, not nothing. -->
        <PublicSiteHeader v-else />
        <template #fallback><PublicSiteHeader /></template>
      </ClientOnly>
    </template>
    <PublicSiteHeader v-else />

    <div class="flex flex-col lg:flex-row flex-1">
      <main id="main-content" tabindex="-1" class="flex-1 min-w-0 focus:outline-none">
        <slot />
      </main>
      <PublicSiteSidebar />
    </div>

    <template v-if="footerBlockId">
      <component :is="resolve(footerBlockId)" v-if="resolve(footerBlockId)" />
      <ClientOnly v-else>
        <component :is="resolve(footerBlockId)" v-if="resolve(footerBlockId)" />
        <!-- The plugin is gone or off: the built-in one, not nothing. -->
        <PublicSiteFooter v-else />
        <template #fallback><PublicSiteFooter /></template>
      </ClientOnly>
    </template>
    <PublicSiteFooter v-else />

    <ClientOnly><PublicCookieConsent /></ClientOnly>
    <ClientOnly><PublicPushNotificationBanner /></ClientOnly>
    <ClientOnly><PublicSignupPrompt /></ClientOnly>
    <ClientOnly><PublicChatWidget /></ClientOnly>
    <ClientOnly><PublicAudioPlayer /></ClientOnly>
  </div>
</template>
