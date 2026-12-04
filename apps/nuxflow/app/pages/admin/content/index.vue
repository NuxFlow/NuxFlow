<script setup lang="ts">
import { SITE_LANGUAGES } from '#shared/lib/site-locale'
import type { ContentTypesResponse } from '#shared/lib/content-type-types'
import type { ContentListItem, ContentListResponse } from '#shared/lib/content-list-types'
import { formatMoney } from '#shared/lib/money'
import { formatEventWhen } from '@nuxflow/canvas/events'
definePageMeta({ layout: 'admin', middleware: ['auth'] })

const route = useRoute()
// Deleting content is editor+ (content/[id].delete.ts).
const siteRole = useSiteRole()
const isAdmin = computed(() => siteRole.can('admin'))
const typeSlug = computed(() => (route.query.type as string) || 'page')

function downloadExport(format: 'json' | 'csv' | 'markdown', onlyCurrentType: boolean) {
  const params = new URLSearchParams({ format })
  if (onlyCurrentType) params.set('type', typeSlug.value)
  window.location.assign(`/api/v1/export/content?${params.toString()}`)
}

const exportMenuItems = computed(() => [
  [
    { label: `Export ${typeTitle.value.toLowerCase()} (JSON)`, icon: 'i-lucide-file-json', onSelect: () => downloadExport('json', true) },
    { label: `Export ${typeTitle.value.toLowerCase()} (CSV)`, icon: 'i-lucide-file-spreadsheet', onSelect: () => downloadExport('csv', true) },
    { label: `Export ${typeTitle.value.toLowerCase()} (Markdown ZIP)`, icon: 'i-lucide-file-text', onSelect: () => downloadExport('markdown', true) },
  ],
  [
    { label: 'Export all content (JSON)', icon: 'i-lucide-download', onSelect: () => downloadExport('json', false) },
    { label: 'Export all content (CSV)', icon: 'i-lucide-download', onSelect: () => downloadExport('csv', false) },
    { label: 'Export all content (Markdown ZIP)', icon: 'i-lucide-archive', onSelect: () => downloadExport('markdown', false) },
  ],
])

// The type's own names (Admin → Content types), so a site's "Properties" reads right; the
// key with an "s" while they load.
const { data: typesData } = useFetch<ContentTypesResponse>('/api/v1/content-types', { server: false })
const pageViewsUrl: string = '/api/v1/analytics/pages'
const { data: pageViewsData } = useFetch<{ readable: boolean; viewsByPath: Record<string, number> }>(pageViewsUrl, { server: false, lazy: true })
function itemViews(row: ContentListItem): number | null {
  if (!pageViewsData.value?.readable) return null
  const map = pageViewsData.value.viewsByPath
  if (row.path) return map[row.path] ?? 0
  const candidates = [
    `/${row.slug}`,
    typeSlug.value === 'post' ? `/blog/${row.slug}` : null,
    typeSlug.value === 'event' ? `/events/${row.slug}` : null,
    row.slug === 'home' ? '/' : null,
  ].filter((p): p is string => Boolean(p))
  for (const p of candidates) {
    if (map[p] !== undefined) return map[p]!
  }
  return 0
}
const currentType = computed(() => typesData.value?.types.find(t => t.slug === typeSlug.value))
const typeTitle = computed(() => currentType.value?.name ?? `${typeSlug.value.charAt(0).toUpperCase()}${typeSlug.value.slice(1)}s`)
const typeSingular = computed(() => (currentType.value?.singularName ?? typeSlug.value).toLowerCase())

useHead({ title: typeTitle })
const typeOptions = computed(() =>
  (typesData.value?.types ?? [])
    .filter(t => t.slug !== 'product' || siteRole.can('editor'))
    .map(t => ({ label: t.name, value: t.slug })),
)

const siteTimeZone = await useSiteTimeZone()
function eventWhen(row: ContentListItem): string {
  return row.eventStartAt
    ? formatEventWhen({ eventStartAt: row.eventStartAt, eventEndAt: row.eventEndAt, eventAllDay: row.eventAllDay }, siteTimeZone.value)
    : 'No date yet'
}

const selectedLocale = ref<string>('all')

// ?term=<id>&termName=<label> — set by the term counts on Admin → Categories & tags.
const router = useRouter()
const termFilter = computed(() => (route.query.term as string | undefined) || undefined)
const termFilterName = computed(() => (route.query.termName as string | undefined) || 'selected term')
function clearTermFilter() {
  const { term: _term, termName: _termName, ...rest } = route.query
  router.replace({ query: rest })
}

const localeOptions = [{ label: 'All Languages', value: 'all' }, ...SITE_LANGUAGES]

// Find, filter and sort (GET /api/v1/content: q, status, sort).
const search = ref(typeof route.query.q === 'string' ? route.query.q : '')
const searchTerm = ref(search.value)
let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(search, (v) => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { searchTerm.value = v.trim() }, 300)
})
const statusFilter = ref<string>('all')
// "Clear the search" when nothing matches: every filter, not only the words typed.
function clearFilters() {
  search.value = ''
  searchTerm.value = ''
  statusFilter.value = 'all'
  selectedLocale.value = 'all'
  if (termFilter.value) clearTermFilter()
}
const statusOptions = [
  { label: 'Any status', value: 'all' },
  { label: 'Draft', value: 'draft' },
  { label: 'In review', value: 'review' },
  { label: 'Scheduled', value: 'scheduled' },
  { label: 'Published', value: 'published' },
  { label: 'Archived', value: 'archived' },
]
const sort = ref<'updated' | 'oldest' | 'title' | 'published'>('updated')
const sortOptions = [
  { label: 'Recently updated', value: 'updated' },
  { label: 'Recently published', value: 'published' },
  { label: 'Title A–Z', value: 'title' },
  { label: 'Oldest first', value: 'oldest' },
]

const PAGE_SIZE = 50
const page = ref(1)
const accumulated = ref<ContentListItem[]>([])
const hasMore = ref(false)
const loadingMore = ref(false)

function listQuery(n: number): Record<string, string> {
  const q: Record<string, string> = { type: typeSlug.value, page: String(n), limit: String(PAGE_SIZE), sort: sort.value }
  if (selectedLocale.value && selectedLocale.value !== 'all') q.locale = selectedLocale.value
  if (termFilter.value) q.term = termFilter.value
  if (searchTerm.value) q.q = searchTerm.value
  if (statusFilter.value !== 'all') q.status = statusFilter.value
  return q
}

const { data: items, refresh: refreshFirstPage } = await useFetch<ContentListResponse>(
  () => '/api/v1/content',
  {
    query: computed(() => listQuery(1)),
    watch: [selectedLocale, typeSlug, termFilter, searchTerm, statusFilter, sort],
  }
)
const total = computed(() => items.value?.total ?? accumulated.value.length)
const filtered = computed(() => Boolean(searchTerm.value) || statusFilter.value !== 'all' || Boolean(termFilter.value) || selectedLocale.value !== 'all')

watch(items, (val) => {
  accumulated.value = val?.items ?? []
  page.value = 1
  hasMore.value = (val?.items?.length ?? 0) === PAGE_SIZE
}, { immediate: true })

async function refresh() {
  await refreshFirstPage()
}

async function loadMore() {
  loadingMore.value = true
  try {
    const next = page.value + 1
    const res = await $fetch<ContentListResponse>('/api/v1/content', { query: listQuery(next) })
    accumulated.value = [...accumulated.value, ...res.items]
    page.value = next
    hasMore.value = res.items.length === PAGE_SIZE
  } finally {
    loadingMore.value = false
  }
}

type Color = 'success' | 'neutral' | 'info' | 'warning' | 'error' | 'primary'
const statusColor: Record<string, Color> = {
  published: 'success',
  draft: 'neutral',
  scheduled: 'info',
  archived: 'warning',
  review: 'warning',
}

const columns = computed(() => [
  ...(canBulk.value ? [{ id: 'select', header: 'Select' }] : []),
  { accessorKey: 'title', header: 'Title' },
  ...(typeSlug.value === 'event' ? [{ accessorKey: 'eventStartAt', header: 'When' }] : []),
  ...(typeSlug.value === 'product' ? [{ id: 'price', header: 'Price' }, { id: 'stock', header: 'Stock' }] : []),
  { accessorKey: 'authorName', header: 'Author' },
  { accessorKey: 'status', header: 'Status' },
  ...(pageViewsData.value?.readable ? [{ id: 'views', header: 'Views (30d)' }] : []),
  { accessorKey: 'updatedAt', header: 'Updated' },
  { id: 'actions', header: actionsHeader },
])

function productPriceLabel(row: ContentListItem): string {
  if (row.priceMinMinor === null || row.priceMinMinor === undefined) return '—'
  const currency = row.currency || 'GBP'
  const min = formatMoney(row.priceMinMinor, currency)
  if (row.priceMaxMinor != null && row.priceMaxMinor !== row.priceMinMinor) {
    return `${min} – ${formatMoney(row.priceMaxMinor, currency)}`
  }
  return min
}

const { run, isRunning } = useAdminAction()
const { confirm } = useConfirm()

// ── Selection and bulk actions (editor+: publishing and deleting are editor actions) ──
// Each item goes through its own PATCH/DELETE, so every rule (dates, homepage, purges,
// hooks) applies exactly as it does one at a time.
const canBulk = computed(() => siteRole.can('editor'))
const selected = ref(new Set<string>())
// A new list (another filter or page of results) starts with nothing selected.
watch(items, () => { selected.value = new Set() })
const allSelected = computed(() => accumulated.value.length > 0 && accumulated.value.every(r => selected.value.has(r.id)))
function toggle(id: string, on: boolean) {
  const next = new Set(selected.value)
  if (on) next.add(id)
  else next.delete(id)
  selected.value = next
}
function toggleAll(on: boolean) {
  selected.value = on ? new Set(accumulated.value.map(r => r.id)) : new Set()
}

async function bulk(action: 'published' | 'draft' | 'delete') {
  const ids = [...selected.value]
  if (!ids.length) return
  if (action === 'delete') {
    const ok = await confirm({
      title: `Delete ${ids.length} item${ids.length === 1 ? '' : 's'}?`,
      description: 'Each is deleted with its translations, comments and history. This can\'t be undone.',
      confirmLabel: 'Delete',
    })
    if (!ok) return
  }
  await run(async () => {
    const failed: string[] = []
    for (const id of ids) {
      const url: string = `/api/v1/content/${id}`
      try {
        if (action === 'delete') await $fetch<Record<string, unknown>>(url, { method: 'DELETE' })
        else await $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { status: action } })
      }
      catch (err) {
        failed.push(`${accumulated.value.find(r => r.id === id)?.title ?? id}: ${getErrorMessage(err, 'failed')}`)
      }
    }
    await refresh()
    if (failed.length) throw new Error(`${failed.length} of ${ids.length} didn't work — ${failed.slice(0, 3).join('; ')}`)
    return ids.length
  }, {
    key: 'bulk',
    successTitle: n => `${n} item${n === 1 ? '' : 's'} ${action === 'delete' ? 'deleted' : action === 'published' ? 'published' : 'moved to drafts'}`,
    errorTitle: 'Some items weren\'t changed',
  })
}

// ── Bulk tag modal ────────────────────────────────────────────────────────────
const bulkTagOpen = ref(false)
const bulkTagMode = ref<'add' | 'remove'>('add')
const bulkTagTaxonomies = ref<Array<{ id: string; name: string; terms: Array<{ id: string; name: string }> }>>([])
const bulkTagTermIds = ref(new Set<string>())
const bulkTagLoading = ref(false)

async function openBulkTag() {
  bulkTagTermIds.value = new Set()
  bulkTagMode.value = 'add'
  bulkTagOpen.value = true
  if (bulkTagTaxonomies.value.length) return
  bulkTagLoading.value = true
  try {
    const taxRes = await $fetch<{ taxonomies: Array<{ id: string; name: string }> }>('/api/v1/taxonomies')
    const groups = await Promise.all(taxRes.taxonomies.map(async (tax) => {
      const url: string = `/api/v1/taxonomies/${tax.id}/terms`
      const termRes = await $fetch<{ terms: Array<{ id: string; name: string }> }>(url)
      return { id: tax.id, name: tax.name, terms: termRes.terms }
    }))
    bulkTagTaxonomies.value = groups.filter(g => g.terms.length > 0)
  }
  finally {
    bulkTagLoading.value = false
  }
}

function toggleBulkTagTerm(termId: string, on: boolean) {
  const next = new Set(bulkTagTermIds.value)
  if (on) next.add(termId)
  else next.delete(termId)
  bulkTagTermIds.value = next
}

async function applyBulkTags() {
  const itemIds = [...selected.value]
  const termIds = [...bulkTagTermIds.value]
  if (!itemIds.length || !termIds.length) return
  const url: string = '/api/v1/content/bulk-terms'
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, {
      method: 'POST',
      body: {
        itemIds,
        addTermIds: bulkTagMode.value === 'add' ? termIds : [],
        removeTermIds: bulkTagMode.value === 'remove' ? termIds : [],
      },
    })
    bulkTagOpen.value = false
    selected.value = new Set()
    await refresh()
  }, {
    key: 'bulk-tags',
    successTitle: `${bulkTagMode.value === 'add' ? 'Tagged' : 'Removed tags from'} ${itemIds.length} item${itemIds.length === 1 ? '' : 's'}`,
    errorTitle: "Couldn't update tags",
  })
}

async function duplicate(row: ContentListItem) {
  await run(async () => {
    const res = await $fetch<{ id: string }>('/api/v1/content', { method: 'POST', body: { duplicateOf: row.id } })
    await navigateTo(`/admin/content/${res.id}`)
  }, { key: `dup:${row.id}`, successTitle: 'Copy made — it\'s a draft', errorTitle: "Couldn't duplicate it" })
}
const deleteId = ref<string | null>(null)
const deleting = computed(() => isRunning('delete'))
const deleteConfirmInput = ref('')

const isDeleteOpen = computed({
  get: () => !!deleteId.value,
  set: (v) => {
    if (!v) {
      deleteId.value = null
      deleteConfirmInput.value = ''
    }
  },
})

function confirmDelete(id: string) {
  deleteId.value = id
  deleteConfirmInput.value = ''
}

async function doDelete() {
  if (!deleteId.value) return
  // See the matching comment in admin/content/[id].vue's save() — plain
  // `string` widening works around a Nitro $fetch type-inference bug for
  // this specific route (unrelated to any auth module).
  const contentUrl: string = `/api/v1/content/${deleteId.value}`
  await run(async () => {
    await $fetch<Record<string, unknown>>(contentUrl, { method: 'DELETE' })
    deleteId.value = null
    await refresh()
  }, { successTitle: 'Content deleted', errorTitle: "Couldn't delete content", key: 'delete' })
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex items-center justify-between gap-3">
      <div class="flex items-center gap-3">
        <h1 class="text-xl font-bold text-gray-900 dark:text-white">{{ typeTitle }}</h1>
        <!-- Every content type, custom ones included (they have no menu entry of their own). -->
        <USelect
          v-if="typeOptions.length > 1"
          :model-value="typeSlug"
          :items="typeOptions"
          size="sm"
          class="w-40"
          aria-label="Content type"
          @update:model-value="(v: string) => router.push({ query: { type: v } })"
        />
        <USelect
          v-model="selectedLocale"
          :items="localeOptions"
          size="sm"
          class="w-40"
        />
        <UBadge v-if="termFilter" variant="soft" size="md" class="gap-1">
          Tagged: {{ termFilterName }}
          <button type="button" class="ml-0.5 opacity-60 hover:opacity-100" aria-label="Clear term filter" @click="clearTermFilter">
            <UIcon name="i-lucide-x" class="w-3 h-3" />
          </button>
        </UBadge>
      </div>
      <div class="flex items-center gap-2">
        <UDropdownMenu v-if="isAdmin" :items="exportMenuItems">
          <UButton variant="outline" color="neutral" icon="i-lucide-download" trailing-icon="i-lucide-chevron-down">
            Export
          </UButton>
        </UDropdownMenu>
        <UButton v-if="typeSlug === 'product' ? siteRole.can('editor') : siteRole.can('author')" :to="`/admin/content/new?type=${typeSlug}`" icon="i-lucide-plus">
          New {{ typeSingular }}
        </UButton>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <UInput v-model="search" icon="i-lucide-search" placeholder="Find by title or address…" size="sm" class="w-64" aria-label="Find by title or address" />
      <USelect v-model="statusFilter" :items="statusOptions" size="sm" class="w-36" aria-label="Status" />
      <USelect v-model="sort" :items="sortOptions" size="sm" class="w-44" aria-label="Sort" />
      <span class="text-xs text-gray-500 ml-auto">{{ total }} {{ total === 1 ? typeSingular : typeTitle.toLowerCase() }}{{ filtered ? ' found' : '' }}</span>
    </div>

    <div v-if="selected.size" class="flex flex-wrap items-center gap-2 rounded-lg border border-primary-200 dark:border-primary-900 bg-primary-50/60 dark:bg-primary-950/30 px-3 py-2">
      <span class="text-sm font-medium text-gray-900 dark:text-white">{{ selected.size }} selected</span>
      <UButton size="xs" variant="soft" icon="i-lucide-globe" :loading="isRunning('bulk')" @click="bulk('published')">Publish</UButton>
      <UButton size="xs" variant="soft" color="neutral" icon="i-lucide-file-pen" :loading="isRunning('bulk')" @click="bulk('draft')">Move to drafts</UButton>
      <UButton size="xs" variant="soft" color="neutral" icon="i-lucide-tag" :loading="isRunning('bulk-tags')" @click="openBulkTag">Tag</UButton>
      <UButton size="xs" variant="soft" color="error" icon="i-lucide-trash-2" :loading="isRunning('bulk')" @click="bulk('delete')">Delete</UButton>
      <UButton size="xs" variant="ghost" color="neutral" class="ml-auto" @click="toggleAll(false)">Clear</UButton>
    </div>

    <UCard>
      <p v-if="!accumulated.length && filtered" class="text-sm text-gray-500 text-center py-8">Nothing matches. <button type="button" class="text-primary-500 hover:underline" @click="clearFilters">Clear the search</button></p>
      <UTable v-else :data="accumulated" :columns="columns">
        <template #select-header>
          <UCheckbox :model-value="allSelected" aria-label="Select all" @update:model-value="(v: boolean | 'indeterminate') => toggleAll(v === true)" />
        </template>
        <template #select-cell="{ row }">
          <UCheckbox :model-value="selected.has(row.original.id)" :aria-label="`Select ${row.original.title}`" @update:model-value="(v: boolean | 'indeterminate') => toggle(row.original.id, v === true)" />
        </template>
        <template #authorName-cell="{ row }">
          <span class="text-sm text-gray-500 dark:text-gray-400">{{ row.original.authorName ?? '—' }}</span>
        </template>
        <template #views-cell="{ row }">
          <span class="text-sm tabular-nums text-gray-500 dark:text-gray-400">{{ itemViews(row.original)?.toLocaleString() ?? '—' }}</span>
        </template>
        <template #title-cell="{ row }">
          <div class="flex items-center gap-2">
            <NuxtLink
              :to="`/admin/content/${row.original.id}`"
              class="font-medium text-gray-900 dark:text-white hover:text-primary-500"
            >
              {{ row.original.title }}
            </NuxtLink>
            <UBadge
              v-if="row.original.locale"
              color="neutral"
              variant="soft"
              size="xs"
              class="uppercase text-[9px] px-1 py-0"
            >
              {{ row.original.locale }}
            </UBadge>
            <UBadge
              v-if="row.original.sourceItemId"
              color="primary"
              variant="soft"
              size="xs"
              class="text-[9px] px-1 py-0"
            >
              Translation
            </UBadge>
          </div>
        </template>

        <template #eventStartAt-cell="{ row }">
          <span class="text-sm text-gray-600 dark:text-gray-300 whitespace-nowrap">{{ eventWhen(row.original) }}</span>
        </template>

        <template #price-cell="{ row }">
          <span class="text-sm text-gray-700 dark:text-gray-200 whitespace-nowrap">{{ productPriceLabel(row.original) }}</span>
        </template>

        <template #stock-cell="{ row }">
          <span v-if="row.original.stockTotal === null || row.original.stockTotal === undefined" class="text-xs text-gray-400">Unlimited</span>
          <UBadge
            v-else-if="row.original.stockTotal === 0"
            color="error"
            variant="soft"
            size="xs"
          >
            Out of stock
          </UBadge>
          <UBadge
            v-else-if="row.original.lowStock"
            color="warning"
            variant="soft"
            size="xs"
          >
            {{ row.original.stockTotal }} left
          </UBadge>
          <span v-else class="text-sm text-gray-700 dark:text-gray-200">{{ row.original.stockTotal }}</span>
        </template>

        <template #status-cell="{ row }">
          <UBadge :color="statusColor[row.original.status] ?? 'neutral'" variant="soft" size="xs" class="capitalize">
            {{ row.original.status }}
          </UBadge>
        </template>

        <template #updatedAt-cell="{ row }">
          <span class="text-sm text-gray-400">
            {{ formatLocalDate(row.original.updatedAt) }}
          </span>
        </template>

        <template #actions-cell="{ row }">
          <div class="flex items-center gap-1 justify-end">
            <UButton :to="`/admin/content/${row.original.id}`" variant="ghost" size="xs" icon="i-lucide-pencil" :aria-label="`Edit ${row.original.title}`" />
            <UButton v-if="siteRole.can('author')" variant="ghost" size="xs" icon="i-lucide-copy" :loading="isRunning(`dup:${row.original.id}`)" :aria-label="`Duplicate ${row.original.title}`" @click="duplicate(row.original)" />
            <UButton v-if="siteRole.can('editor')" variant="ghost" size="xs" icon="i-lucide-trash-2" color="error" :aria-label="`Delete ${row.original.title}`" @click="confirmDelete(row.original.id)" />
          </div>
        </template>
      </UTable>
      <div v-if="hasMore" class="flex justify-center pt-3">
        <UButton variant="outline" color="neutral" size="sm" :loading="loadingMore" @click="loadMore">
          Load more
        </UButton>
      </div>
    </UCard>

    <!-- Delete confirmation modal -->
    <UModal v-model:open="isDeleteOpen" title="Delete content?">
      <template #body>
        <div class="space-y-4">
          <p class="text-sm text-gray-500 dark:text-gray-400">
            This permanently deletes the item with its translations, comments and revision history.
          </p>
          <div class="p-3 bg-red-50 dark:bg-red-950/20 border border-red-100 dark:border-red-900/30 rounded-lg flex items-start gap-2.5">
            <UIcon name="i-lucide-alert-triangle" class="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
            <div>
              <p class="text-xs font-semibold text-red-800 dark:text-red-300">Warning: This action cannot be undone.</p>
              <p class="text-[11px] text-red-700/80 dark:text-red-400/80 mt-0.5">Once deleted, you will not be able to recover this item or any of its history.</p>
            </div>
          </div>
          <UFormField label="Type 'DELETE' to confirm:">
            <UInput v-model="deleteConfirmInput" placeholder="DELETE" class="w-full font-mono uppercase" />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <UButton variant="outline" color="neutral" @click="isDeleteOpen = false">Cancel</UButton>
        <UButton
          variant="solid"
          class="!bg-red-600 hover:!bg-red-700 !text-white font-semibold shadow-sm transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          :loading="deleting"
          :disabled="deleteConfirmInput !== 'DELETE'"
          @click="doDelete"
        >
          Delete permanently
        </UButton>
      </template>
    </UModal>

    <!-- Bulk tag modal -->
    <UModal v-model:open="bulkTagOpen" :title="`Tag ${selected.size} selected item${selected.size === 1 ? '' : 's'}`">
      <template #body>
        <div class="space-y-4">
          <div class="flex gap-1 p-1 bg-gray-100 dark:bg-gray-800 rounded-lg w-fit text-xs">
            <button
              type="button"
              class="px-3 py-1.5 rounded-md font-medium transition-colors"
              :class="bulkTagMode === 'add' ? 'bg-white dark:bg-gray-900 shadow-sm text-gray-900 dark:text-white' : 'text-gray-500'"
              @click="bulkTagMode = 'add'"
            >
              Add terms
            </button>
            <button
              type="button"
              class="px-3 py-1.5 rounded-md font-medium transition-colors"
              :class="bulkTagMode === 'remove' ? 'bg-white dark:bg-gray-900 shadow-sm text-gray-900 dark:text-white' : 'text-gray-500'"
              @click="bulkTagMode = 'remove'"
            >
              Remove terms
            </button>
          </div>

          <div v-if="bulkTagLoading" class="py-4 flex items-center gap-2 text-sm text-gray-400">
            <UIcon name="i-lucide-loader-2" class="w-4 h-4 animate-spin" />
            Loading categories &amp; tags…
          </div>

          <p v-else-if="!bulkTagTaxonomies.length" class="text-sm text-gray-400">
            No categories or tags created yet. Add some under Categories &amp; tags first.
          </p>

          <div v-else class="space-y-4 max-h-72 overflow-y-auto pr-1">
            <div v-for="group in bulkTagTaxonomies" :key="group.id" class="space-y-1.5">
              <p class="text-xs font-semibold uppercase tracking-wide text-gray-400">{{ group.name }}</p>
              <div class="flex flex-wrap gap-2">
                <label
                  v-for="term in group.terms"
                  :key="term.id"
                  class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs cursor-pointer transition-colors"
                  :class="bulkTagTermIds.has(term.id)
                    ? 'border-primary-500 bg-primary-50 dark:bg-primary-950/40 text-primary-700 dark:text-primary-300'
                    : 'border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300'"
                >
                  <input
                    type="checkbox"
                    class="sr-only"
                    :checked="bulkTagTermIds.has(term.id)"
                    @change="toggleBulkTagTerm(term.id, ($event.target as HTMLInputElement).checked)"
                  >
                  <span>{{ term.name }}</span>
                </label>
              </div>
            </div>
          </div>
        </div>
      </template>
      <template #footer>
        <UButton variant="ghost" @click="bulkTagOpen = false">Cancel</UButton>
        <UButton
          :loading="isRunning('bulk-tags')"
          :disabled="!bulkTagTermIds.size"
          @click="applyBulkTags"
        >
          {{ bulkTagMode === 'add' ? 'Apply tags' : 'Remove tags' }}
        </UButton>
      </template>
    </UModal>
  </div>
</template>
