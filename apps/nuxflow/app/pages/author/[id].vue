<script setup lang="ts">
import type { PublicPostCard } from '#shared/lib/listing-types'
import type { PublicSite } from '#shared/lib/public-site-types'
import { NuxImage } from '@nuxflow/canvas'

interface AuthorArchiveResponse {
  author: {
    id: string
    name: string
    image: string | null
    bio: string | null
    website: string | null
  }
  posts: PublicPostCard[]
  total: number
  page: number
  limit: number
  totalPages: number
}

const { t, lang: textLang } = usePublicText()
const route = useRoute()
const router = useRouter()
const authorId = computed(() => String(route.params.id ?? ''))
const page = computed(() => Math.max(1, Number(route.query.page) || 1))

const { data: site } = await useFetch<PublicSite>('/api/public/site', { headers: useRequestHeaders(['host']) })
const postsPerPage = computed(() => site.value?.postsPerPage ?? 10)

const { data, error } = await useFetch<AuthorArchiveResponse>(() => `/api/public/authors/${encodeURIComponent(authorId.value)}`, {
  query: computed(() => ({ page: page.value, limit: postsPerPage.value })),
  headers: useRequestHeaders(['host']),
})

if (import.meta.server && error.value) {
  const requestEvent = useRequestEvent()
  if (requestEvent) setResponseStatus(requestEvent, error.value.statusCode ?? 404)
}

const canonicalBase = computed(() => site.value?.canonicalBase ?? '')
const siteName = computed(() => site.value?.name ?? '')
const authorName = computed(() => data.value?.author.name ?? 'Author')
const pageTitle = computed(() => (page.value > 1 ? `${authorName.value} — Page ${page.value}` : authorName.value))
const pageDesc = computed(() => data.value?.author.bio?.trim() || `Posts by ${authorName.value}${siteName.value ? ` on ${siteName.value}` : ''}.`)
const pageUrl = computed(() => canonicalBase.value ? `${canonicalBase.value}/author/${encodeURIComponent(authorId.value)}${page.value > 1 ? `?page=${page.value}` : ''}` : '')

useSeoMeta({
  title: pageTitle,
  description: pageDesc,
  ogType: 'profile',
  ogTitle: computed(() => siteName.value ? `${pageTitle.value} — ${siteName.value}` : pageTitle.value),
  ogDescription: pageDesc,
  ogUrl: pageUrl,
  ogImage: computed(() => data.value?.author.image || site.value?.seo?.ogImage || undefined),
})

useHead({
  script: computed(() => {
    if (!data.value || !canonicalBase.value) return []
    const a = data.value.author
    return [{
      type: 'application/ld+json',
      innerHTML: JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'ProfilePage',
        url: pageUrl.value,
        mainEntity: {
          '@type': 'Person',
          name: a.name,
          ...(a.bio ? { description: a.bio } : {}),
          ...(a.image ? { image: a.image } : {}),
          ...(a.website ? { url: a.website } : {}),
        },
      }),
    }]
  }),
})

function goToPage(p: number) {
  router.push({ query: { ...route.query, page: p > 1 ? p : undefined } })
}
</script>

<template>
  <div class="max-w-4xl mx-auto px-4 py-12 space-y-10">
    <template v-if="data">
      <!-- Author header -->
      <header class="flex flex-col sm:flex-row items-start sm:items-center gap-5 pb-8 border-b border-gray-200 dark:border-gray-800">
        <UAvatar :src="data.author.image ?? undefined" :alt="data.author.name" size="3xl" />
        <div class="min-w-0 space-y-2">
          <p class="text-xs font-medium uppercase tracking-wide text-gray-400">Author</p>
          <h1 class="text-3xl font-bold text-gray-900 dark:text-white">{{ data.author.name }}</h1>
          <p v-if="data.author.bio" class="text-sm text-gray-600 dark:text-gray-400 whitespace-pre-line max-w-2xl">
            {{ data.author.bio }}
          </p>
          <div class="flex flex-wrap items-center gap-4 text-xs text-gray-500 pt-1">
            <span>{{ data.total }} post{{ data.total !== 1 ? 's' : '' }}</span>
            <a
              v-if="data.author.website"
              :href="data.author.website"
              target="_blank"
              rel="noopener nofollow ugc"
              class="inline-flex items-center gap-1 text-primary-600 dark:text-primary-400 hover:underline"
            >
              <UIcon name="i-lucide-globe" class="w-3.5 h-3.5" />
              {{ data.author.website.replace(/^https?:\/\//, '').replace(/\/$/, '') }}
            </a>
          </div>
        </div>
      </header>

      <!-- Posts -->
      <div class="space-y-8">
        <article v-for="(post, i) in data.posts" :key="post.id" class="group">
          <NuxtLink :to="post.path" class="block">
            <NuxImage
              v-if="post.ogImage"
              :src="post.ogImage"
              :alt="post.title"
              :width="800"
              :height="224"
              fit="cover"
              class="w-full h-56 object-cover rounded-xl mb-4"
              :loading="i === 0 ? 'eager' : 'lazy'"
            />
            <h2 class="text-xl font-semibold text-gray-900 dark:text-white group-hover:text-primary-500 transition-colors">
              {{ post.title }}
            </h2>
          </NuxtLink>
          <p v-if="post.excerpt" class="mt-2 text-gray-500 text-sm leading-relaxed line-clamp-3">
            {{ post.excerpt }}
          </p>
          <div class="flex items-center gap-4 mt-3">
            <time v-if="post.publishedAt" class="text-xs text-gray-400">
              {{ formatDate(post.publishedAt, '—', textLang) }}
            </time>
            <NuxtLink :to="post.path" class="text-xs text-primary-500 hover:underline font-medium">
              {{ t('readMore') }}
            </NuxtLink>
          </div>
          <div class="mt-6 border-b border-gray-100 dark:border-gray-800" />
        </article>
      </div>

      <!-- Pagination -->
      <div v-if="data.totalPages > 1" class="flex items-center justify-center gap-2">
        <UButton
          variant="outline"
          size="sm"
          icon="i-lucide-chevron-left"
          :aria-label="t('previous')"
          :disabled="page <= 1"
          @click="goToPage(page - 1)"
        />
        <span class="text-sm text-gray-500">Page {{ page }} of {{ data.totalPages }}</span>
        <UButton
          variant="outline"
          size="sm"
          icon="i-lucide-chevron-right"
          :aria-label="t('next')"
          :disabled="page >= data.totalPages"
          @click="goToPage(page + 1)"
        />
      </div>
    </template>

    <div v-else class="min-h-[50vh] flex items-center justify-center">
      <div class="text-center space-y-2">
        <p class="text-5xl font-bold text-gray-200 dark:text-gray-800">404</p>
        <p class="text-gray-500">{{ t('pageNotFound') }}</p>
        <UButton to="/blog" variant="link">{{ t('blog') }}</UButton>
      </div>
    </div>
  </div>
</template>
