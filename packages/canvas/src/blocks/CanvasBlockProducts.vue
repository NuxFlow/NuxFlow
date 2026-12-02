<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { SpacingValue } from '../types'
import { spacingToCss } from '../utils/spacing'
import { useCanvasHost, type CanvasProductPage, type CanvasProductsQuery } from '../host'
import { useBlockData } from '../composables/useBlockData'
import NuxImage from './NuxImage.vue'

const props = withDefaults(defineProps<{
  title?: string
  description?: string
  collection?: string
  columns?: string
  limit?: number
  /** Search, sorting and pages under the title. */
  showControls?: boolean
  bgColor?: string
  textColor?: string
  padding?: SpacingValue
}>(), {
  title: 'Shop',
  description: '',
  collection: '',
  columns: '3',
  limit: 12,
  showControls: false,
  bgColor: undefined,
  textColor: undefined,
  padding: undefined,
})

const host = useCanvasHost()

const containerStyle = computed(() => ({
  backgroundColor: props.bgColor || 'transparent',
  color: props.textColor || 'inherit',
  padding: spacingToCss(props.padding, '60px 24px'),
}))

const gridClass = computed(() => ({
  2: 'sm:grid-cols-2',
  3: 'sm:grid-cols-2 lg:grid-cols-3',
  4: 'sm:grid-cols-2 lg:grid-cols-4',
}[props.columns] ?? 'sm:grid-cols-2 lg:grid-cols-3'))

// In the server-rendered page for search engines, then checked again in the browser: the
// page around it is cached whole, and prices and stock change without that page being saved.
const page = ref(1)
const sort = ref<NonNullable<CanvasProductsQuery['sort']>>('newest')
const searchText = ref('')
const search = ref('')
const perPage = computed(() => Number(props.limit) || 12)
const query = computed<CanvasProductsQuery>(() => ({
  limit: perPage.value,
  collection: props.collection.trim() || undefined,
  ...(props.showControls ? { page: page.value, sort: sort.value, search: search.value || undefined } : {}),
}))
const list = useBlockData<CanvasProductPage>(
  () => `products:${JSON.stringify(query.value)}`,
  async () => {
    if (host.listProductPage) return host.listProductPage(query.value)
    const products = (await host.listProducts?.(query.value)) ?? []
    return { products, total: products.length }
  },
  { refreshOnMount: true },
)
const products = computed(() => list.data.value?.products ?? [])
const pages = computed(() => Math.max(1, Math.ceil((list.data.value?.total ?? 0) / perPage.value)))
watch([sort, search], () => { page.value = 1 })
function runSearch() {
  search.value = searchText.value.trim()
}
function goTo(n: number) {
  page.value = Math.min(Math.max(1, n), pages.value)
}
const loaded = computed(() => !list.pending.value || Boolean(list.data.value))
watch(list.error, (err) => { if (err) console.error('Failed to load products:', err) })
</script>

<template>
  <section class="canvas-products w-full" :style="containerStyle">
    <div class="mx-auto max-w-6xl px-6">
      <div v-if="title || description" class="text-center mb-10 space-y-3">
        <h2 v-if="title" class="text-3xl font-extrabold tracking-tight leading-tight md:text-4xl text-gray-900 dark:text-white">{{ title }}</h2>
        <p v-if="description" class="text-lg text-gray-500 dark:text-gray-400 max-w-2xl mx-auto whitespace-pre-wrap">{{ description }}</p>
      </div>
      <form v-if="showControls" class="canvas-products-controls mb-8 flex flex-wrap items-end justify-center gap-3 text-sm" role="search" @submit.prevent="runSearch">
        <label class="flex flex-col gap-1">
          <span class="font-medium">Search</span>
          <input v-model="searchText" type="search" maxlength="100" class="rounded-md border border-current/20 bg-transparent px-2 py-1.5" @search="runSearch">
        </label>
        <label class="flex flex-col gap-1">
          <span class="font-medium">Sort by</span>
          <select v-model="sort" class="rounded-md border border-current/20 bg-transparent px-2 py-1.5">
            <option value="newest">Newest first</option>
            <option value="price-asc">Price: low to high</option>
            <option value="price-desc">Price: high to low</option>
            <option value="name">Name</option>
          </select>
        </label>
        <button type="submit" class="rounded-md border border-current/20 px-3 py-1.5">Search</button>
      </form>
      <p v-if="loaded && products.length === 0" class="text-center text-sm text-gray-500 dark:text-gray-400">{{ search ? 'Nothing matches that search.' : 'No products to show yet.' }}</p>
      <div class="canvas-products-grid grid gap-6" :class="gridClass" :data-count="products.length">
        <a v-for="p in products" :key="p.id" :href="p.path" class="canvas-product-card group flex flex-col">
          <div class="aspect-square overflow-hidden rounded-2xl bg-gray-100 dark:bg-gray-800">
            <NuxImage v-if="p.image" :src="p.image" :alt="p.title" :width="600" :height="600" fit="cover" class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105" />
          </div>
          <p class="mt-3 font-semibold text-gray-900 dark:text-white">{{ p.title }}</p>
          <p class="text-sm text-gray-700 dark:text-gray-300">
            {{ p.price }}
            <s v-if="p.compareAt" class="ml-1 text-gray-400">{{ p.compareAt }}</s>
            <span v-if="!p.available" class="ml-2 text-xs text-gray-500">Sold out</span>
          </p>
        </a>
      </div>
      <nav v-if="showControls && pages > 1" class="canvas-products-pages mt-10 flex items-center justify-center gap-4 text-sm" aria-label="Product pages">
        <button type="button" class="rounded-md border border-current/20 px-3 py-1.5 disabled:opacity-40" :disabled="page <= 1" @click="goTo(page - 1)">Previous</button>
        <span>Page {{ page }} of {{ pages }}</span>
        <button type="button" class="rounded-md border border-current/20 px-3 py-1.5 disabled:opacity-40" :disabled="page >= pages" @click="goTo(page + 1)">Next</button>
      </nav>
    </div>
  </section>
</template>
