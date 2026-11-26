<script setup lang="ts">
import type { PostsResponse } from '#shared/lib/listing-types'
import type { PublicSite } from '#shared/lib/public-site-types'
import { imageVariantsMapKey, NuxImage } from '@nuxflow/canvas'
// The blog lists originals, so its words and dates are in the site's own language.
const { t, lang: textLang } = usePublicText()

const route = useRoute()
const router = useRouter()
const page = computed(() => Math.max(1, Number(route.query.page) || 1))
const archiveYear = computed(() => {
  const n = Number(route.query.year)
  return Number.isInteger(n) && n >= 1970 && n <= 2100 ? n : undefined
})
const archiveMonth = computed(() => {
  if (!archiveYear.value) return undefined
  const n = Number(route.query.month)
  return Number.isInteger(n) && n >= 1 && n <= 12 ? n : undefined
})
const activeArchiveValue = computed({
  get: () => {
    if (!archiveYear.value) return 'all'
    return archiveMonth.value ? `${archiveYear.value}-${String(archiveMonth.value).padStart(2, '0')}` : String(archiveYear.value)
  },
  set: (val: string) => {
    if (!val || val === 'all') {
      router.push({ query: {} })
      return
    }
    const [y, m] = val.split('-')
    router.push({ query: { year: y, ...(m ? { month: String(Number(m)) } : {}) } })
  },
})

type BlogLayout = 'list' | 'grid'
const layout = ref<BlogLayout>('list')

onMounted(() => {
  const saved = localStorage.getItem('blog-layout') as BlogLayout | null
  if (saved === 'list' || saved === 'grid') layout.value = saved
})

function setLayout(l: BlogLayout) {
  layout.value = l
  localStorage.setItem('blog-layout', l)
}

const { data: site } = await useFetch<PublicSite>('/api/public/site', { headers: useRequestHeaders(['host']) })
const postsPerPage = computed(() => site.value?.postsPerPage ?? 10)

const { data: archivesData } = await useFetch<{ months: Array<{ year: number; month: number; count: number }> }>('/api/public/archives', {
  headers: useRequestHeaders(['host']),
})

function formatMonthLabel(year: number, month: number): string {
  try {
    return new Intl.DateTimeFormat(textLang.value || 'en', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, 1)))
  }
  catch {
    return `${year}-${String(month).padStart(2, '0')}`
  }
}

const archiveOptions = computed(() => [
  { label: 'All dates', value: 'all' },
  ...(archivesData.value?.months ?? []).map(m => ({
    label: `${formatMonthLabel(m.year, m.month)} (${m.count})`,
    value: `${m.year}-${String(m.month).padStart(2, '0')}`,
  })),
])

const archiveHeading = computed(() => {
  if (!archiveYear.value) return ''
  return archiveMonth.value ? formatMonthLabel(archiveYear.value, archiveMonth.value) : String(archiveYear.value)
})

const { data, error } = await useFetch<PostsResponse>('/api/public/posts', {
  // Posts only — without `type` the endpoint lists every public item, pages included.
  query: computed(() => ({
    type: 'post',
    page: page.value,
    limit: postsPerPage.value,
    ...(archiveYear.value ? { year: archiveYear.value } : {}),
    ...(archiveMonth.value ? { month: archiveMonth.value } : {}),
  })),
  headers: useRequestHeaders(['host']),
})

provide(imageVariantsMapKey, computed(() => data.value?.mediaVariants ?? {}))

const canonicalBase = computed(() => site.value?.canonicalBase ?? '')
const siteName = computed(() => site.value?.name ?? '')
const blogHeading = computed(() => site.value?.blogTitle || t('blog'))

const blogTitle = computed(() => {
  const base = archiveHeading.value ? `${blogHeading.value} — ${archiveHeading.value}` : blogHeading.value
  return page.value > 1 ? `${base} — Page ${page.value}` : base
})
const blogDesc = computed(() => {
  const latest = data.value?.posts.slice(0, 3).map(p => p.title).join(', ')
  const who = siteName.value ? ` from ${siteName.value}` : ''
  return latest ? `The latest articles${who}: ${latest}.` : `Articles and updates${who}.`
})
const blogUrl = computed(() => canonicalBase.value ? `${canonicalBase.value}/blog${page.value > 1 ? `?page=${page.value}` : ''}` : '')

useSeoMeta({
  title: blogTitle,
  description: blogDesc,
  ogType: 'website',
  ogTitle: computed(() => siteName.value ? `${blogTitle.value} — ${siteName.value}` : blogTitle.value),
  ogDescription: blogDesc,
  ogUrl: blogUrl,
  ogImage: computed(() => site.value?.seo?.ogImage || undefined),
  twitterCard: 'summary',
})

useHead({
  script: computed(() => {
    if (!data.value || !canonicalBase.value) return []
    return [{
      type: 'application/ld+json',
      innerHTML: JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: blogTitle.value,
        description: blogDesc.value,
        url: blogUrl.value,
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: data.value.total,
          itemListElement: data.value.posts.map((p, i) => ({ '@type': 'ListItem', position: (page.value - 1) * postsPerPage.value + i + 1, url: `${canonicalBase.value}${p.path}`, name: p.title })),
        },
        ...(siteName.value ? { publisher: { '@type': 'Organization', name: siteName.value } } : {}),
      }),
    }]
  }),
})

function goToPage(p: number) {
  router.push({ query: { ...route.query, page: p > 1 ? p : undefined } })
}

</script>

<template>
  <div class="max-w-5xl mx-auto px-4 py-12 space-y-8">
    <!-- Header -->
    <div class="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 class="text-3xl font-bold text-gray-900 dark:text-white">{{ blogHeading }}</h1>
        <div class="mt-1 flex flex-wrap items-center gap-2 text-gray-500 text-sm">
          <span v-if="archiveHeading" class="font-medium text-gray-700 dark:text-gray-300">{{ archiveHeading }} ·</span>
          <span v-if="data">{{ data.total }} post{{ data.total !== 1 ? 's' : '' }}</span>
          <NuxtLink v-if="archiveHeading" to="/blog" class="text-xs text-primary-500 hover:underline">Show all</NuxtLink>
        </div>
      </div>
      <div class="flex items-center gap-2" data-no-print>
        <USelect
          v-if="archiveOptions.length > 1"
          v-model="activeArchiveValue"
          :items="archiveOptions"
          size="sm"
          class="w-48"
          aria-label="Filter by archive month"
        />
        <!-- Layout toggle -->
        <div class="flex items-center gap-1 bg-gray-100 dark:bg-gray-800 rounded-lg p-1">
        <button
          type="button"
          :class="layout === 'list' ? 'bg-white dark:bg-gray-700 shadow text-gray-900 dark:text-white' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'"
          class="p-1.5 rounded-md transition-colors"
          title="List view"
          @click="setLayout('list')"
        >
          <span class="i-lucide-list w-4 h-4 block" />
        </button>
        <button
          type="button"
          :class="layout === 'grid' ? 'bg-white dark:bg-gray-700 shadow text-gray-900 dark:text-white' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'"
          class="p-1.5 rounded-md transition-colors"
          title="Grid view"
          @click="setLayout('grid')"
        >
          <span class="i-lucide-layout-grid w-4 h-4 block" />
        </button>
        </div>
      </div>
    </div>

    <!-- Posts -->
    <div v-if="data && data.posts.length > 0">
      <!-- Grid layout -->
      <div v-if="layout === 'grid'" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
        <article
          v-for="(post, i) in data.posts"
          :key="post.id"
          class="group rounded-2xl border border-gray-200 dark:border-gray-800 overflow-hidden hover:shadow-md transition-shadow bg-white dark:bg-gray-900"
        >
          <NuxtLink :to="post.path" class="block">
            <div class="relative overflow-hidden aspect-[4/3] bg-gray-100 dark:bg-gray-800">
              <NuxImage
                v-if="post.ogImage"
                :src="post.ogImage"
                :alt="post.title"
                :width="600"
                :height="450"
                fit="cover"
                class="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                :loading="i === 0 ? 'eager' : 'lazy'"
              />
              <div v-else class="w-full h-full flex items-center justify-center">
                <span class="i-lucide-image w-10 h-10 text-gray-300" />
              </div>
            </div>
            <div class="p-4 space-y-2">
              <h2 class="font-semibold text-gray-900 dark:text-white group-hover:text-primary-500 transition-colors leading-snug line-clamp-2">
                {{ post.title }}
              </h2>
              <p v-if="post.excerpt" class="text-sm text-gray-500 leading-relaxed line-clamp-2">
                {{ post.excerpt }}
              </p>
              <time v-if="post.publishedAt" class="block text-xs text-gray-400">
                {{ formatDate(post.publishedAt, '—', textLang) }}
              </time>
            </div>
          </NuxtLink>
        </article>
      </div>

      <!-- List layout -->
      <div v-else class="max-w-3xl space-y-8">
        <article
          v-for="(post, i) in data.posts"
          :key="post.id"
          class="group"
        >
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
    </div>

    <p v-else-if="error" class="text-red-500 text-sm">Something went wrong loading posts. Please try again later.</p>
    <p v-else-if="data" class="text-gray-400 text-sm">{{ t('noPosts') }}</p>

    <!-- Pagination -->
    <div v-if="data && data.totalPages > 1" class="flex items-center justify-center gap-2">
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
  </div>
</template>
