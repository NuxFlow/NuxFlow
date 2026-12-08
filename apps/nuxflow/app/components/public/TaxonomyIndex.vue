<script setup lang="ts">
import type { TaxonomyOverview } from '#shared/lib/listing-types'
import type { PublicSite } from '#shared/lib/public-site-types'
import { localizeSiteName, localizeTaxonomyName, localizeTermName } from '#shared/lib/site-translations'
import type { PublicSiteInfo } from '~/utils/seo'

// Overview page for /{taxonomy}: every term with published content, nested for a
// hierarchical taxonomy, with counts (a parent's count includes its sub-terms').
const props = defineProps<{ taxonomySlug: string }>()

const route = useRoute()
const router = useRouter()
const { t: text } = usePublicText()
// A long flat tag list comes a page at a time (?page=N, kept in the canonical like /blog's).
const page = computed(() => Math.max(1, Number(route.query.page) || 1))
const { data: site } = await usePublicSite()
const { data, error } = await useFetch<TaxonomyOverview>(
  () => `/api/public/taxonomy/${props.taxonomySlug}${page.value > 1 ? `?page=${page.value}` : ''}`,
  { headers: useRequestHeaders(['host']) },
)

if (error.value) {
  const status = getErrorStatus(error.value)
  throw createError({ statusCode: status ?? 500, message: status === 404 ? 'Page not found' : 'Something went wrong' })
}

const menuLocaleQuery = useMenuLocaleQuery()
const activeLocale = computed(() => menuLocaleQuery.value.locale)

// The API returns terms already in manual order; nest them by parent slug.
const rows = computed(() => flattenTermTree((data.value?.terms ?? [])
  .map((t, i) => ({
    ...t,
    name: localizeTermName(site.value, props.taxonomySlug, t.slug, t.name, activeLocale.value),
    id: t.slug,
    parentId: t.parentSlug,
    sortOrder: i,
  }))))

const canonicalBase = computed(() => site.value?.canonicalBase ?? '')
const siteName = computed(() => localizeSiteName(site.value, activeLocale.value))
const title = computed(() => data.value ? localizeTaxonomyName(site.value, props.taxonomySlug, data.value.taxonomy.name, activeLocale.value) : '')
const description = computed(() => data.value?.taxonomy.description
  || `All ${data.value?.taxonomy.name.toLowerCase() ?? ''}${siteName.value ? ` on ${siteName.value}` : ''}.`)
const shownPage = computed(() => data.value?.page ?? 1)
const url = computed(() => canonicalBase.value ? `${canonicalBase.value}/${props.taxonomySlug}${shownPage.value > 1 ? `?page=${shownPage.value}` : ''}` : '')
const pageOffset = computed(() => (shownPage.value - 1) * (data.value?.pageSize ?? 0))
function goToPage(p: number) {
  router.push({ query: { ...route.query, page: p > 1 ? p : undefined } })
}

useSeoMeta({
  title: computed(() => shownPage.value > 1 ? `${title.value} — Page ${shownPage.value}` : title.value),
  description,
  robots: computed(() => (site.value?.seo?.noindexTaxonomies || data.value?.taxonomy.noindex ? 'noindex,follow' : undefined)),
  ogTitle: title,
  ogDescription: description,
  ogType: 'website',
  ogUrl: url,
  ogImage: computed(() => site.value?.seo?.ogImage || undefined),
})

useHead({
  script: computed(() => {
    if (!data.value || !url.value) return []
    return [{
      type: 'application/ld+json',
      innerHTML: JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: title.value,
        description: description.value,
        url: url.value,
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: data.value.totalTerms,
          itemListElement: data.value.terms.map((t, i) => ({
            '@type': 'ListItem', position: pageOffset.value + i + 1, name: t.name, url: `${canonicalBase.value}/${props.taxonomySlug}/${t.slug}`,
          })),
        },
      }),
    }]
  }),
})
</script>

<template>
  <div v-if="data" class="max-w-3xl mx-auto px-4 py-12 space-y-8">
    <div>
      <h1 class="text-3xl font-bold">{{ title }}</h1>
      <p v-if="data.taxonomy.description" class="mt-2 text-gray-500">{{ data.taxonomy.description }}</p>
    </div>

    <ul v-if="rows.length" class="divide-y divide-gray-100 dark:divide-gray-800">
      <li
        v-for="term in rows"
        :key="term.slug"
        class="py-3"
        :style="{ paddingLeft: `${term.depth * 1.5}rem` }"
      >
        <NuxtLink :to="`/${data.taxonomy.slug}/${term.slug}`" class="group flex items-baseline justify-between gap-4">
          <span class="font-medium group-hover:text-primary-500 transition-colors">{{ term.name }}</span>
          <span class="text-sm text-gray-400 shrink-0">{{ term.total }}</span>
        </NuxtLink>
        <p v-if="term.description" class="text-sm text-gray-500 mt-0.5">{{ term.description }}</p>
      </li>
    </ul>
    <p v-else class="text-gray-400 text-sm">Nothing has been published here yet.</p>

    <div v-if="data.totalPages > 1" class="flex items-center justify-center gap-2">
      <UButton
        variant="outline"
        size="sm"
        icon="i-lucide-chevron-left"
        :aria-label="text('previous')"
        :disabled="shownPage <= 1"
        @click="goToPage(shownPage - 1)"
      />
      <span class="text-sm text-gray-500">Page {{ shownPage }} of {{ data.totalPages }}</span>
      <UButton
        variant="outline"
        size="sm"
        icon="i-lucide-chevron-right"
        :aria-label="text('next')"
        :disabled="shownPage >= data.totalPages"
        @click="goToPage(shownPage + 1)"
      />
    </div>
  </div>
</template>
