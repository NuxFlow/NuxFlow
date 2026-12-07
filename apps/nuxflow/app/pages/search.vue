<script setup lang="ts">
import type { SearchResponse, SemanticResponse, SemanticResult } from '#shared/lib/search-types'
const { t } = usePublicText()
const route = useRoute()
const router = useRouter()
const hydrated = ref(false)
onMounted(() => { hydrated.value = true })

const ALL_VALUE = '__all__'
const query = ref(typeof route.query.q === 'string' ? route.query.q : '')
const typeFilter = ref(typeof route.query.type === 'string' ? route.query.type : ALL_VALUE)
const localeFilter = ref(typeof route.query.locale === 'string' ? route.query.locale : ALL_VALUE)
const page = ref(Math.max(1, Number(route.query.page) || 1))

const { data, pending, error, execute } = await useLazyFetch<SearchResponse>('/api/v1/search', {
  query: computed(() => ({
    q: query.value || undefined,
    type: typeFilter.value === ALL_VALUE ? undefined : typeFilter.value,
    locale: localeFilter.value === ALL_VALUE ? undefined : localeFilter.value,
    page: page.value,
  })),
  immediate: true,
})

const typeOptions = computed(() => [
  { label: 'All types', value: ALL_VALUE },
  ...(data.value?.types ?? []).map(ct => ({ label: ct.name, value: ct.slug })),
])

const localeOptions = computed(() => [
  { label: 'All languages', value: ALL_VALUE },
  ...(data.value?.locales ?? []).map(loc => ({ label: loc.toUpperCase(), value: loc })),
])

const totalPages = computed(() => {
  const total = data.value?.total ?? 0
  const limit = data.value?.limit ?? 20
  return Math.max(1, Math.ceil(total / limit))
})

// Internal search results are kept out of indexes (also sent as X-Robots-Tag by
// server/middleware/05.seo-headers.ts and disallowed in robots.txt).
useSeoMeta({ title: computed(() => query.value ? `${t('search')}: ${query.value}` : t('search')), robots: 'noindex,follow' })

// Semantic search is a supplement, not a replacement (see CLAUDE.md's Search section) —
// only tried as a fallback when keyword search comes up empty, rather than always running
// both in parallel for every query (most searches match keywords fine and don't need it).
const semanticResults = ref<SemanticResult[]>([])
const semanticPending = ref(false)

async function fetchSemanticFallback() {
  semanticResults.value = []
  if (!query.value || page.value > 1) return
  semanticPending.value = true
  try {
    const res = await $fetch<SemanticResponse>('/api/v1/search/semantic', { query: { q: query.value } })
    if (res.available) semanticResults.value = res.results
  } catch {
    // Silent — this is a best-effort fallback on top of the primary search above, which
    // already has its own error state.
  } finally {
    semanticPending.value = false
  }
}

watch(data, (d) => {
  if (d && d.results.length === 0 && query.value && page.value === 1) fetchSemanticFallback()
  else semanticResults.value = []
})

function syncUrl() {
  const next: Record<string, string> = {}
  if (query.value.trim()) next.q = query.value.trim()
  if (typeFilter.value !== ALL_VALUE) next.type = typeFilter.value
  if (localeFilter.value !== ALL_VALUE) next.locale = localeFilter.value
  if (page.value > 1) next.page = String(page.value)
  router.replace({ query: next })
}

function search() {
  page.value = 1
  syncUrl()
  execute()
}

watch([typeFilter, localeFilter], () => {
  page.value = 1
  syncUrl()
  execute()
})

function goToPage(nextPage: number) {
  page.value = Math.max(1, Math.min(totalPages.value, nextPage))
  syncUrl()
  execute()
}
</script>

<template>
  <div class="max-w-3xl mx-auto px-4 py-12 space-y-8">
    <h1 class="text-3xl font-bold text-gray-900 dark:text-white">{{ t('search') }}</h1>

    <form class="space-y-3" @submit.prevent="search">
      <div class="flex gap-2">
        <UInput
          v-model="query"
          :placeholder="t('searchPlaceholder')"
          icon="i-lucide-search"
          size="lg"
          class="flex-1"
          :loading="hydrated && pending"
          autofocus
        />
        <UButton type="submit" size="lg" :loading="hydrated && pending">{{ t('search') }}</UButton>
      </div>
      <div v-if="(data?.types?.length ?? 0) > 1 || (data?.locales?.length ?? 0) > 1" class="flex flex-wrap gap-2">
        <USelect
          v-if="(data?.types?.length ?? 0) > 1"
          v-model="typeFilter"
          :items="typeOptions"
          size="sm"
          aria-label="Filter by type"
          class="w-44"
        />
        <USelect
          v-if="(data?.locales?.length ?? 0) > 1"
          v-model="localeFilter"
          :items="localeOptions"
          size="sm"
          aria-label="Filter by language"
          class="w-40"
        />
      </div>
    </form>

    <p v-if="error && !pending" class="text-red-500 text-sm">
      {{ t('searchFailed') }}
    </p>

    <div v-if="data && !pending">
      <template v-if="data.results.length === 0 && query">
        <p class="text-gray-400 text-sm mb-6">
          {{ t('noMatches', { q: query }) }}
        </p>

        <div v-if="semanticPending" class="text-sm text-gray-400">{{ t('lookingRelated') }}</div>
        <template v-else-if="semanticResults.length">
          <p class="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3">{{ t('related') }}</p>
          <ul class="space-y-4">
            <li v-for="result in semanticResults" :key="result.id">
              <NuxtLink v-if="result.path" :to="result.path" class="text-sm font-medium text-gray-900 dark:text-white hover:text-primary-500 transition-colors">
                {{ result.title }}
              </NuxtLink>
            </li>
          </ul>
        </template>
      </template>

      <template v-else-if="data.results.length > 0">
        <p class="text-xs text-gray-500 mb-4">
          {{ data.total }} {{ data.total === 1 ? 'result' : 'results' }}
        </p>
        <ul class="space-y-6">
          <li
            v-for="result in data.results"
            :key="result.id"
            class="border-b border-gray-100 dark:border-gray-800 pb-6 last:border-0"
          >
            <div class="flex flex-wrap items-center gap-2">
              <NuxtLink
                v-if="result.path"
                :to="result.path"
                class="group"
              >
                <h2 class="text-lg font-semibold text-gray-900 dark:text-white group-hover:text-primary-500 transition-colors">
                  {{ result.title }}
                </h2>
              </NuxtLink>
              <h2 v-else class="text-lg font-semibold text-gray-900 dark:text-white">{{ result.title }}</h2>
              <UBadge v-if="result.typeName" :label="result.typeName" variant="subtle" color="neutral" size="xs" />
            </div>
            <!-- Each segment is rendered as plain text (auto-escaped) — the excerpt is
                 author-controlled content, so it's never trusted as raw HTML. Only the
                 <mark> wrapper itself is real markup, applied structurally below. -->
            <p v-if="result.excerptSegments.length" class="mt-1 text-sm text-gray-500 leading-relaxed">
              <template v-for="(segment, i) in result.excerptSegments" :key="i">
                <mark v-if="segment.highlighted" class="bg-yellow-100 dark:bg-yellow-900/40 rounded px-0.5">{{ segment.text }}</mark>
                <template v-else>{{ segment.text }}</template>
              </template>
            </p>
          </li>
        </ul>

        <div v-if="totalPages > 1" class="flex items-center justify-between pt-6 text-sm text-gray-500">
          <UButton size="sm" variant="outline" icon="i-lucide-chevron-left" :disabled="page <= 1" @click="goToPage(page - 1)">Previous</UButton>
          <span>Page {{ page }} of {{ totalPages }}</span>
          <UButton size="sm" variant="outline" trailing-icon="i-lucide-chevron-right" :disabled="!data.hasMore" @click="goToPage(page + 1)">Next</UButton>
        </div>
      </template>
    </div>
  </div>
</template>
