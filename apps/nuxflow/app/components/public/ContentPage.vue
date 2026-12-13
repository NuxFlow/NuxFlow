<script setup lang="ts">
import { SHARE_IMAGE_HEIGHT, SHARE_IMAGE_WIDTH } from '#shared/lib/share-image'
import { localizeSeoDefaults, localizeSiteName, localizeTaxonomyName, localizeTermName } from '#shared/lib/site-translations'
import type { PublicSite } from '#shared/lib/public-site-types'
import type { TierSummary } from '#shared/lib/membership-types'
import { imageVariantsMapKey, NuxImage } from '@nuxflow/canvas'
import type { PublicSiteInfo } from '~/utils/seo'
import { PAGE_REDIRECT_HEADER, type PublicPage, type PublicPageRedirect, type PublicTerm } from '#shared/lib/public-page-types'
import type { FieldDetail } from '#shared/lib/custom-fields'
import { postOutline, tocHeadings } from '#shared/lib/post-outline'
// NuxFlow's own words and dates in the page's language (shared/lib/public-text.ts).
const { t, lang: textLang } = usePublicText()

/**
 * A published content item rendered at `slugPath` (e.g. `about`, `es/about`, `es`).
 * Rendered by the catch-all `[...slug].vue`, and also by `[taxonomySlug]/[termSlug].vue`
 * for two-segment paths that turn out to be a translated page (`/es/about`) rather than a
 * taxonomy archive — Vue Router ranks that two-segment route above the catch-all, so
 * without this a translated URL could never reach the page renderer at all.
 */
const props = defineProps<{ slugPath: string }>()

interface GateData {
  gated: true
  reason?: 'members' | 'tier'
  requiredTier: string | null
  tiers: TierSummary[]
  /** Set while the site has paused new memberships: its message. */
  signupsPaused?: string | null
}

// A redirect rule on this address (a renamed page's old slug, an imported rule) comes back
// as data rather than an HTTP redirect, which fetch would silently follow to the target's
// HTML. Kept out of `page` so nothing renders a half-empty page before we move on.
const pageRedirect = ref<PublicPageRedirect['redirect'] | null>(null)
const routeForRedirect = useRoute()
const { data: page, error, refresh } = await useFetch<PublicPage>(() => `/api/public/pages/${props.slugPath}`, {
  headers: { ...useRequestHeaders(['host', 'cookie']), [PAGE_REDIRECT_HEADER]: 'json' },
  transform: (body: PublicPage | PublicPageRedirect) => {
    if ('redirect' in body && body.redirect) {
      pageRedirect.value = body.redirect
      return null as unknown as PublicPage
    }
    pageRedirect.value = null
    return body as PublicPage
  },
})

function followPageRedirect(r: PublicPageRedirect['redirect']) {
  // Keep the visitor's query string, as the server-side redirect middleware does.
  const query = routeForRedirect.fullPath.split('?')[1]
  const to = query && !r.to.includes('?') ? `${r.to}?${query}` : r.to
  return navigateTo(to, { redirectCode: r.statusCode, replace: true, external: /^https?:\/\//i.test(to) })
}
if (pageRedirect.value) await followPageRedirect(pageRedirect.value)
watch(pageRedirect, (r) => { if (r) void followPageRedirect(r) })

provide(imageVariantsMapKey, computed(() => page.value?.mediaVariants ?? {}))

// A missing or broken page renders its message here rather than through Nuxt's error
// page, so tell the visitor-analytics beacon (page-views.client.ts) not to count it. A
// paywall or password prompt (402/401) is still a view of a real page.
const uncountedPath = useUncountedViewPath()
const currentRoute = useRoute()
watchEffect(() => {
  const status = getErrorStatus(error.value)
  if (status && status !== 401 && status !== 402) uncountedPath.value = currentRoute.path
})

// The gate details are the API error's `data` (Nitro's error body is { statusCode,
// message, data }, and useFetch's error keeps that body as error.data). Derived from
// `error` rather than set in an onResponseError hook: `error` is carried from the server
// render to the browser in the payload, a plain ref set during SSR is not — so a
// hook-set flag vanished on hydration and the visitor got a bare error screen.
function gateBody(): Record<string, unknown> | null {
  const body = (error.value as { data?: { data?: unknown } } | null)?.data
  const inner = body?.data
  return inner && typeof inner === 'object' ? inner as Record<string, unknown> : null
}
// Membership gate (402): the paywall with the site's plans.
const gated = computed<GateData | null>(() => {
  const d = getErrorStatus(error.value) === 402 ? gateBody() : null
  return d?.gated ? d as unknown as GateData : null
})
// Password-protected page (401 + passwordRequired): the password form.
const locked = computed<{ title: string } | null>(() => {
  const d = getErrorStatus(error.value) === 401 ? gateBody() : null
  return d?.passwordRequired ? { title: typeof d.title === 'string' ? d.title : '' } : null
})

async function onUnlocked() {
  await refresh()
}

// This component renders its own inline error/paywall UI instead of throwing (so the
// rest of the layout keeps rendering), which means Nuxt's own error-boundary status
// propagation never kicks in — without this, a missing/gated page would otherwise
// silently ship as a 200, which search engines then index as a real, live page.
if (import.meta.server) {
  const errStatus = getErrorStatus(error.value)
  if (gated.value) {
    setSsrResponseStatus(402)
  } else if (locked.value) {
    setSsrResponseStatus(401)
  } else if (error.value && errStatus !== 402) {
    setSsrResponseStatus(errStatus ?? 500)
  }
}

// Share available translations with layout/header via useState
const activeLocalesState = useActiveLocales()
watch(page, (val) => {
  activeLocalesState.value = val?.availableLocales || []
}, { immediate: true })
// Leaving for a page with no translations (the blog, search) mustn't keep these languages.
onBeforeUnmount(() => { activeLocalesState.value = [] })

// Deduped with layout's fetch — no extra request
const { data: site } = await usePublicSite()
const canonicalBase = computed(() => site.value?.canonicalBase ?? '')
const siteName = computed(() => localizeSiteName(site.value, page.value?.locale))
const siteSeo = computed(() => site.value?.seo)
const localizedSeo = computed(() => localizeSeoDefaults(site.value, page.value?.locale))

const isHome = computed(() => page.value?.path === '/' || page.value?.slug === 'home')
// A missing page says so in the tab; a gated or locked page doesn't borrow the homepage's
// SEO title (which already ends in the site name, so the tab read "Site | Site — …").
const errorTitle = computed(() => {
  const status = getErrorStatus(error.value)
  if (!error.value || status === 402) return ''
  if (status === 401) return locked.value?.title ?? ''
  return status === 404 ? t('pageNotFound') : status === 410 ? t('pageRemoved') : t('somethingWrong')
})
const pageTitle = computed(() => page.value?.seoTitle || page.value?.title || (error.value ? errorTitle.value : localizedSeo.value.title) || '')
const pageDesc = computed(() => page.value?.seoDescription || page.value?.excerpt || localizedSeo.value.description || '')
// One canonical URL per item: an explicit override, else the item's own public path
// (translations → /{locale}/{source slug}, homepage → /) — never the raw `about-es` slug
// or a locale-prefixed fallback URL serving the original.
const pageUrl = computed(() => {
  if (page.value?.canonicalUrl) return page.value.canonicalUrl
  const path = page.value?.path ?? `/${page.value?.slug ?? props.slugPath}`
  return canonicalBase.value ? `${canonicalBase.value}${path}` : ''
})

// Social scrapers and search engines need an absolute image URL; media served through
// the Worker (/_nuxflow/media/...) is stored site-relative, so resolve it against this
// request's own origin. Already-absolute URLs pass through unchanged. Falls back to the
// page's automatic title picture, then the site's default share image (Admin → SEO).
const requestOrigin = useRequestURL().origin
const socialTitle = computed(() => page.value?.socialTitle || pageTitle.value)
const socialDesc = computed(() => page.value?.socialDescription || pageDesc.value)
const shareImage = computed(() => absolutize(page.value?.socialImage || page.value?.ogImage || page.value?.autoShareImage, requestOrigin) || siteSeo.value?.ogImage || undefined)
const shareImageIsFeatured = computed(() => Boolean(page.value?.ogImage) && !page.value?.socialImage)
// The automatic picture's size is known, so say it (social networks lay the card out sooner).
const shareImageIsAuto = computed(() => !page.value?.socialImage && !page.value?.ogImage && Boolean(page.value?.autoShareImage))
// Nothing of the page's own: the site's default share image, whose library row the site
// payload describes.
const shareImageIsSiteDefault = computed(() => !page.value?.socialImage && !page.value?.ogImage && !page.value?.autoShareImage && Boolean(siteSeo.value?.ogImage))
const shareImageAlt = computed(() => {
  if (shareImageIsFeatured.value) return page.value?.ogImageAlt || undefined
  if (shareImageIsAuto.value) return page.value?.title
  if (shareImageIsSiteDefault.value) return siteSeo.value?.ogImageAlt || undefined
  return undefined
})
const shareImageSize = computed((): { width?: number, height?: number } => {
  if (shareImageIsFeatured.value) return { width: page.value?.ogImageWidth || undefined, height: page.value?.ogImageHeight || undefined }
  if (shareImageIsAuto.value) return { width: SHARE_IMAGE_WIDTH, height: SHARE_IMAGE_HEIGHT }
  if (shareImageIsSiteDefault.value) return { width: siteSeo.value?.ogImageWidth || undefined, height: siteSeo.value?.ogImageHeight || undefined }
  return {}
})
const isArticle = computed(() => page.value?.type?.slug === 'post')

useSeoMeta({
  title: pageTitle,
  description: pageDesc,
  robots: computed(() => (locked.value || gated.value ? 'noindex,nofollow' : robotsWithImagePreview(page.value?.robots))),
  ogTitle: socialTitle,
  ogDescription: socialDesc,
  ogImage: shareImage,
  // Alt text and size describe the featured image, the automatic picture or the site default —
  // not a separate social image, whose details aren't known here.
  ogImageAlt: shareImageAlt,
  ogImageWidth: computed(() => shareImageSize.value.width),
  ogImageHeight: computed(() => shareImageSize.value.height),
  ogType: computed(() => (isArticle.value ? 'article' : 'website')),
  ogUrl: pageUrl,
  ogSiteName: siteName,
  ogLocale: computed(() => ogLocale(page.value?.locale)),
  articlePublishedTime: computed(() => (isArticle.value ? toIsoDate(page.value?.publishedAt) : undefined)),
  articleModifiedTime: computed(() => (isArticle.value ? toIsoDate(page.value?.updatedAt) : undefined)),
  articleAuthor: computed(() => (isArticle.value && page.value?.author?.name ? [page.value.author.name] : undefined)),
  twitterCard: computed(() => (shareImage.value ? 'summary_large_image' : 'summary')),
  twitterTitle: socialTitle,
  twitterDescription: socialDesc,
  twitterImage: shareImage,
  twitterImageAlt: computed(() => (shareImageIsAuto.value ? undefined : shareImageAlt.value)),
})

useHead({
  htmlAttrs: {
    lang: computed(() => page.value?.locale || site.value?.locale || 'en'),
  },
  link: computed(() => {
    if (!page.value) return []
    const links: HeadLink[] = []
    if (pageUrl.value) links.push({ rel: 'canonical' as const, href: pageUrl.value })
    // hreflang: every translation of this page (itself included) plus x-default → original.
    const alternates = page.value.alternates ?? []
    if (alternates.length > 1 && canonicalBase.value) {
      for (const a of alternates) links.push({ rel: 'alternate' as const, hreflang: a.locale, href: `${canonicalBase.value}${a.path}` })
      links.push({ rel: 'alternate' as const, hreflang: 'x-default', href: `${canonicalBase.value}${alternates[0]!.path}` })
    }
    // Markdown alternate for AI agents (server/middleware/06.markdown.ts).
    if (siteSeo.value?.markdownEnabled && page.value.path) {
      links.push({ rel: 'alternate' as const, type: 'text/markdown', href: `${page.value.path === '/' ? '/index' : page.value.path}.md` })
    }
    return links
  }),
  script: computed(() => {
    if (!page.value || !pageUrl.value) return []
    return buildPageJsonLd({
      title: pageTitle.value,
      description: pageDesc.value,
      url: pageUrl.value,
      image: shareImage.value,
      locale: page.value.locale ?? undefined,
      publishedAt: page.value.publishedAt,
      updatedAt: page.value.updatedAt,
      author: page.value.author,
      type: page.value.type,
      event: page.value.event,
      product: page.value.product,
      terms: page.value.terms ?? [],
      schemaType: page.value.schemaType,
      content: page.value.content,
      isHome: isHome.value,
      videos: page.value.videos,
    }, {
      name: siteName.value,
      base: canonicalBase.value,
      logoUrl: absolutize(site.value?.logoUrl, requestOrigin),
    }).map(schema => ({ type: 'application/ld+json', innerHTML: JSON.stringify(schema) }))
  }),
})

// The item's terms grouped per taxonomy, hierarchical ones (categories) first.
const termGroups = computed(() => {
  const loc = page.value?.locale
  const groups = new Map<string, { slug: string; name: string; isHierarchical: boolean; terms: PublicTerm[] }>()
  for (const t of page.value?.terms ?? []) {
    const taxName = localizeTaxonomyName(site.value, t.taxonomySlug, t.taxonomyName, loc)
    const termName = localizeTermName(site.value, t.taxonomySlug, t.termSlug, t.termName, loc)
    const g = groups.get(t.taxonomySlug) ?? { slug: t.taxonomySlug, name: taxName, isHierarchical: t.isHierarchical, terms: [] }
    g.terms.push({ ...t, termName, taxonomyName: taxName })
    groups.set(t.taxonomySlug, g)
  }
  return [...groups.values()].sort((a, b) => Number(b.isHierarchical) - Number(a.isHierarchical) || a.name.localeCompare(b.name))
})

const isCanvasPage = computed(() => {
  const c = page.value?.content
  return typeof c === 'object' && c !== null && (c as { type: string }).type === 'canvas'
})

// Reading time (posts) and an "On this page" list (any prose page with three or more
// sections), both from the stored document; heading ids match render-tiptap.ts. Each can be
// switched off in Settings → Appearance.
const outline = computed(() => (page.value && !isCanvasPage.value ? postOutline(page.value.content) : null))
const readingMinutes = computed(() => (isArticle.value && site.value?.showReadingTime !== false ? outline.value?.readingMinutes ?? 0 : 0))
const toc = computed(() => (outline.value && site.value?.showToc !== false && !page.value?.product ? tocHeadings(outline.value) : []))

const audioTrack = useAudioTrack()
function playEpisode() {
  if (!page.value?.episode) return
  audioTrack.value = { src: page.value.episode.audioUrl, title: page.value.title, link: page.value.path ?? undefined, duration: page.value.episode.duration || undefined }
}

// "Listen to this article" — generates audio on demand (see api/public/listen/[slug].post.ts)
// rather than pre-fetching on every page load, since most visitors never click it and each
// click costs a real Workers AI TTS call.
// The voice (Deepgram Aura-2 English) reads every language as English, so the button is
// only offered on English pages — the listen route refuses the rest too.
const canListen = computed(() => site.value?.showListen === true && /^en(?:-|$)/i.test(page.value?.locale || site.value?.locale || 'en'))
const listenAudioUrl = ref<string | null>(null)
const listenLoading = ref(false)
const listenError = ref(false)

// The audio is made in one go and a long article takes half a minute (QA GAP-017: only a
// spinner on the button), so count the seconds where the visitor can see them.
const listenSeconds = ref(0)
let listenTimer: ReturnType<typeof setInterval> | undefined

async function listenToArticle() {
  if (listenAudioUrl.value || listenLoading.value || !page.value) return
  listenLoading.value = true
  listenError.value = false
  listenSeconds.value = 0
  listenTimer = setInterval(() => { listenSeconds.value++ }, 1000)
  try {
    const res = await fetch(`/api/public/listen/${page.value.slug}`, { method: 'POST' })
    if (!res.ok) throw new Error(`Request failed (${res.status})`)
    const blob = await res.blob()
    listenAudioUrl.value = URL.createObjectURL(blob)
  } catch {
    listenError.value = true
  } finally {
    listenLoading.value = false
    clearInterval(listenTimer)
  }
}

onBeforeUnmount(() => {
  clearInterval(listenTimer)
  if (listenAudioUrl.value) URL.revokeObjectURL(listenAudioUrl.value)
})

const formattedDate = computed(() => formatDate(page.value?.publishedAt, '', textLang.value) || null)
// Posts edited a day or more after publishing say so (a freshness signal for readers,
// search engines and AI answers; dateModified is in the JSON-LD already).
const updatedIso = computed(() => (isArticle.value && site.value?.showUpdatedDate !== false ? shownUpdatedDate(page.value?.publishedAt, page.value?.updatedAt) : undefined))
const formattedUpdated = computed(() => (updatedIso.value ? formatDate(updatedIso.value, '', textLang.value) || null : null))

// Back from a membership checkout (?subscribed=1): the payment provider's webhook may not
// have arrived yet, so wait a little and check again rather than show the paywall at once.
const justSubscribed = computed(() => currentRoute.query.subscribed === '1')
const waitingForMembership = ref(false)
onMounted(async () => {
  if (!justSubscribed.value || !gated.value) return
  waitingForMembership.value = true
  for (let i = 0; i < 10 && gated.value; i++) {
    await new Promise(resolve => setTimeout(resolve, 3000))
    await refresh()
  }
  waitingForMembership.value = false
})
</script>

<template>
  <div>
    <!-- Membership gate: 402 response -->
    <div v-if="gated" class="max-w-4xl mx-auto px-6 py-12">
      <div v-if="waitingForMembership" class="max-w-md mx-auto text-center py-16 space-y-3" role="status">
        <UIcon name="i-lucide-loader-2" class="w-8 h-8 animate-spin text-primary-500 mx-auto" />
        <p class="font-semibold text-gray-900 dark:text-white">Thanks — setting up your membership</p>
        <p class="text-sm text-gray-500">This page opens as soon as your payment is confirmed. It usually takes a few seconds.</p>
      </div>
      <MembershipsPaywall v-else :tiers="gated.tiers" :reason="gated.reason" :required-tier="gated.requiredTier" :signups-paused="gated.signupsPaused" />
    </div>

    <!-- Password-protected page: 401 response -->
    <PublicPasswordGate v-else-if="locked" :title="locked.title" :path="slugPath" @unlocked="onUnlocked" />

    <!-- Normal page rendering -->
    <template v-else-if="page">
      <!-- Canvas pages: full-width, no container — blocks handle their own layout -->
      <template v-if="isCanvasPage">
        <div v-if="page.event" class="max-w-4xl mx-auto px-6 pt-8">
          <PublicEventDetails :event="page.event" :item-id="page.id" :locale="page.locale ?? undefined" />
        </div>
        <div v-if="page.product" class="max-w-5xl mx-auto px-6 pt-8">
          <h1 class="text-3xl font-bold text-gray-900 dark:text-white mb-6">{{ page.title }}</h1>
          <PublicProductDetails :product="page.product" :title="page.title" :image="page.ogImage" />
        </div>
        <NuxBlock :content="page.content" />
        <div v-if="page.details?.length" class="max-w-4xl mx-auto px-6 pb-12">
          <PublicItemDetails :details="page.details" />
        </div>
        <CommentSection v-if="page.hasComments" :item-id="page.id" :closed="Boolean(page.commentsClosed)" class="max-w-4xl mx-auto px-6 py-12" />
      </template>

      <!-- Rich-text / other content: contained with title -->
      <!-- .nux-article: the reading column the Visual Customizer's "Article width" sets. -->
      <div v-else class="mx-auto px-6 py-12" :class="page.product ? 'max-w-5xl' : 'max-w-4xl nux-article'">
        <!-- A product: its pictures, price and options, then the description below. -->
        <template v-if="page.product">
          <h1 class="text-3xl font-bold text-gray-900 dark:text-white mb-6">{{ page.title }}</h1>
          <PublicProductDetails :product="page.product" :title="page.title" :image="page.ogImage" class="mb-10" />
        </template>
        <!-- Featured image — likely the page's LCP element, so eager not lazy -->
        <NuxImage
          v-if="page.ogImage && !page.product"
          :src="page.ogImage"
          :alt="page.ogImageAlt || page.title"
          :focus="page.ogImagePosition"
          :width="1200"
          :height="512"
          fit="cover"
          loading="eager"
          class="w-full h-64 object-cover rounded-2xl mb-8"
        />

        <h1 v-if="!page.product" class="text-4xl font-bold text-gray-900 dark:text-white mb-4">
          {{ page.title }}
        </h1>

        <!-- Author + date meta -->
        <PublicEventDetails v-if="page.event" :event="page.event" :item-id="page.id" :locale="page.locale ?? undefined" class="mb-8" />
        <div v-else-if="!page.product && (page.author || formattedDate)" class="flex items-center gap-3 mb-8 text-sm text-gray-500">
          <template v-if="page.author">
            <NuxtLink
              v-if="page.author.id && isArticle"
              :to="`/author/${page.author.id}`"
              class="inline-flex items-center gap-2 hover:text-primary-500 transition-colors"
            >
              <UAvatar
                :src="page.author.image ?? undefined"
                :alt="page.author.name"
                size="sm"
              />
              <span class="font-medium text-gray-700 dark:text-gray-300 hover:text-primary-500">{{ page.author.name }}</span>
            </NuxtLink>
            <template v-else>
              <UAvatar
                :src="page.author.image ?? undefined"
                :alt="page.author.name"
                size="sm"
              />
              <span class="font-medium text-gray-700 dark:text-gray-300">{{ page.author.name }}</span>
            </template>
          </template>
          <span v-if="page.author && formattedDate" class="text-gray-300 dark:text-gray-600">·</span>
          <time v-if="formattedDate" :datetime="toIsoDate(page.publishedAt)">{{ formattedDate }}</time>
          <template v-if="formattedDate && formattedUpdated && formattedUpdated !== formattedDate">
            <span class="text-gray-300 dark:text-gray-600">·</span>
            <time class="nux-updated-date" :datetime="updatedIso">{{ t('updated', { date: formattedUpdated }) }}</time>
          </template>
          <template v-if="readingMinutes">
            <span class="text-gray-300 dark:text-gray-600">·</span>
            <span class="nux-reading-time">{{ t('minRead', { n: readingMinutes }) }}</span>
          </template>
        </div>

        <!-- A podcast episode: plays in the site-wide player, which keeps going between pages. -->
        <div v-if="page.episode" class="nux-episode mb-8 flex flex-wrap items-center gap-3">
          <UButton icon="i-lucide-play" size="lg" @click="playEpisode">{{ t('playEpisode') }}</UButton>
          <span class="text-sm text-gray-500">
            <template v-if="page.episode.season">Season {{ page.episode.season }} · </template>
            <template v-if="page.episode.episode">Episode {{ page.episode.episode }}</template>
            <template v-if="page.episode.episode && page.episode.duration"> · </template>
            {{ page.episode.duration }}
          </span>
          <a v-if="site?.podcast" :href="site.podcast.feedUrl" class="text-sm text-gray-500 underline hover:text-primary-500">Subscribe (RSS)</a>
        </div>

        <!-- Listen to this article (AI text-to-speech) -->
        <div v-if="canListen" class="mb-8">
          <audio v-if="listenAudioUrl" :src="listenAudioUrl" controls class="w-full max-w-sm" />
          <UButton
            v-else
            size="sm"
            variant="soft"
            :icon="listenLoading ? undefined : 'i-lucide-headphones'"
            :loading="listenLoading"
            @click="listenToArticle"
          >
            {{ t('listen') }}
          </UButton>
          <p v-if="listenLoading" class="text-xs text-gray-500 dark:text-gray-400 mt-1" role="status" data-testid="listen-progress">
            Making the audio — a long article can take up to half a minute. {{ listenSeconds }}s
          </p>
          <p v-if="listenError" class="text-xs text-red-500 mt-1">Couldn't generate audio for this article.</p>
        </div>

        <nav v-if="toc.length" class="nux-toc mb-8 rounded-xl border border-gray-200 dark:border-gray-800 p-4 text-sm" aria-label="On this page">
          <details open>
            <summary class="cursor-pointer font-semibold text-gray-900 dark:text-white">{{ t('onThisPage') }}</summary>
            <ol class="mt-3 space-y-1.5">
              <li v-for="h in toc" :key="h.id" :class="h.level === 3 ? 'pl-4' : ''">
                <a :href="`#${h.id}`" class="text-gray-600 dark:text-gray-400 hover:text-primary-500">{{ h.text }}</a>
              </li>
            </ol>
          </details>
        </nav>

        <PublicItemDetails v-if="page.details?.length" :details="page.details" class="mb-8" />

        <NuxBlock :content="page.content" />

        <!-- Categories & tags -->
        <div v-if="termGroups.length" class="mt-10 space-y-2 text-sm">
          <div v-for="group in termGroups" :key="group.slug" class="flex flex-wrap items-center gap-2">
            <span class="text-gray-500">{{ group.name }}:</span>
            <NuxtLink
              v-for="t in group.terms"
              :key="t.termSlug"
              :to="t.path"
              rel="tag"
              class="rounded-full bg-gray-100 dark:bg-gray-800 px-2.5 py-0.5 text-gray-700 dark:text-gray-300 hover:text-primary-500 transition-colors"
            >
              {{ t.termName }}
            </NuxtLink>
          </div>
        </div>

        <!-- Social share (hidden on utility legal pages or when disabled in Settings → Appearance) -->
        <PublicShareButtons
          v-if="site?.showShareButtons !== false && !['privacy', 'terms', 'cookies'].includes(page.slug)"
          :title="page.title"
          class="mt-10 pt-8 border-t border-gray-100 dark:border-gray-800"
        />

        <!-- About the author: shown when they've written a bio or given a website (/account) -->
        <aside v-if="isArticle && page.author && (page.author.bio || page.author.website)" class="mt-8 flex gap-4 rounded-xl border border-gray-100 dark:border-gray-800 p-5" aria-label="About the author">
          <UAvatar :src="page.author.image ?? undefined" :alt="page.author.name" size="lg" />
          <div class="min-w-0 space-y-1">
            <NuxtLink v-if="page.author.id" :to="`/author/${page.author.id}`" class="font-semibold text-gray-900 dark:text-white hover:text-primary-500 transition-colors">
              {{ page.author.name }}
            </NuxtLink>
            <p v-else class="font-semibold text-gray-900 dark:text-white">{{ page.author.name }}</p>
            <p v-if="page.author.bio" class="text-sm text-gray-600 dark:text-gray-400 whitespace-pre-line">{{ page.author.bio }}</p>
            <a v-if="page.author.website" :href="page.author.website" target="_blank" rel="noopener nofollow ugc" class="inline-flex items-center gap-1 text-sm text-primary-600 dark:text-primary-400 hover:underline">
              <UIcon name="i-lucide-globe" class="w-3.5 h-3.5" />
              {{ page.author.website.replace(/^https:\/\//, '').replace(/\/$/, '') }}
            </a>
          </div>
        </aside>

        <!-- Previous / next post navigation -->
        <nav
          v-if="isArticle && (page.prevPost || page.nextPost)"
          data-no-print
          aria-label="Post navigation"
          class="mt-10 pt-8 border-t border-gray-100 dark:border-gray-800 grid grid-cols-1 sm:grid-cols-2 gap-4"
        >
          <NuxtLink
            v-if="page.prevPost"
            :to="page.prevPost.path"
            class="group rounded-xl border border-gray-200 dark:border-gray-800 p-4 hover:border-primary-400 transition-colors"
          >
            <span class="text-xs text-gray-400 flex items-center gap-1">
              <UIcon name="i-lucide-arrow-left" class="w-3.5 h-3.5" />
              {{ t('previous') }}
            </span>
            <p class="mt-1 font-medium text-gray-900 dark:text-white group-hover:text-primary-500 transition-colors line-clamp-2">
              {{ page.prevPost.title }}
            </p>
          </NuxtLink>
          <div v-else />
          <NuxtLink
            v-if="page.nextPost"
            :to="page.nextPost.path"
            class="group rounded-xl border border-gray-200 dark:border-gray-800 p-4 hover:border-primary-400 transition-colors sm:text-right"
          >
            <span class="text-xs text-gray-400 inline-flex items-center gap-1 sm:justify-end">
              {{ t('next') }}
              <UIcon name="i-lucide-arrow-right" class="w-3.5 h-3.5" />
            </span>
            <p class="mt-1 font-medium text-gray-900 dark:text-white group-hover:text-primary-500 transition-colors line-clamp-2">
              {{ page.nextPost.title }}
            </p>
          </NuxtLink>
        </nav>

        <!-- Related posts -->
        <section
          v-if="isArticle && page.relatedPosts?.length"
          data-no-print
          aria-label="Related posts"
          class="mt-10 pt-8 border-t border-gray-100 dark:border-gray-800 space-y-4"
        >
          <h2 class="text-lg font-semibold text-gray-900 dark:text-white">Related posts</h2>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <NuxtLink
              v-for="rel in page.relatedPosts"
              :key="rel.path"
              :to="rel.path"
              class="group rounded-xl border border-gray-200 dark:border-gray-800 overflow-hidden hover:border-primary-400 transition-colors bg-white dark:bg-gray-900"
            >
              <NuxImage
                v-if="rel.ogImage"
                :src="rel.ogImage"
                :focus="rel.ogImagePosition"
                :alt="rel.title"
                :width="400"
                :height="225"
                fit="cover"
                class="w-full aspect-video object-cover"
              />
              <div class="p-3 space-y-1">
                <p class="font-medium text-sm text-gray-900 dark:text-white group-hover:text-primary-500 transition-colors line-clamp-2">
                  {{ rel.title }}
                </p>
                <time v-if="rel.publishedAt" class="block text-xs text-gray-400">
                  {{ formatDate(rel.publishedAt, '—', textLang) }}
                </time>
              </div>
            </NuxtLink>
          </div>
        </section>

        <CommentSection v-if="page.hasComments" :item-id="page.id" :closed="Boolean(page.commentsClosed)" />
      </div>
    </template>

    <div v-else-if="error && getErrorStatus(error) !== 402" class="min-h-[60vh] flex items-center justify-center">
      <div class="text-center">
        <p class="text-6xl font-bold text-gray-200 dark:text-gray-800" aria-hidden="true">{{ getErrorStatus(error) }}</p>
        <h1 class="mt-2 text-lg font-medium text-gray-500">
          {{ getErrorStatus(error) === 404 ? t('pageNotFound') : getErrorStatus(error) === 410 ? t('pageRemoved') : t('somethingWrong') }}
        </h1>
        <UButton to="/" variant="link" class="mt-4">{{ t('goHome') }}</UButton>
      </div>
    </div>
  </div>
</template>
