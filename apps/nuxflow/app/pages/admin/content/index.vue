<script setup lang="ts">
import { SITE_LANGUAGES } from '#shared/lib/site-locale'
import type { ContentTypesResponse } from '#shared/lib/content-type-types'
import type { ContentListItem, ContentListResponse } from '#shared/lib/content-list-types'
import { formatMoney } from '#shared/lib/money'
import { TRASH_DAYS } from '#shared/lib/content-trash'
import { formatEventWhen } from '@nuxflow/canvas/events'
definePageMeta({ layout: 'admin', middleware: ['auth'] })

const route = useRoute()
// Deleting content is editor+ (content/[id].delete.ts).
const siteRole = useSiteRole()
const isAdmin = computed(() => siteRole.can('admin'))
// No type = every type ("All content" in the sidebar); ?type=page and so on narrows it.
const ALL_TYPES = 'all'
const typeSlug = computed(() => (route.query.type as string) || ALL_TYPES)
const isAllTypes = computed(() => typeSlug.value === ALL_TYPES)

function downloadExport(format: 'json' | 'csv' | 'markdown', onlyCurrentType: boolean) {
  const params = new URLSearchParams({ format })
  if (onlyCurrentType) params.set('type', typeSlug.value)
  window.location.assign(`/api/v1/export/content?${params.toString()}`)
}

const exportMenuItems = computed(() => [
  ...(isAllTypes.value ? [] : [[
    { label: `Export ${inSentence(typeTitle.value)} (JSON)`, icon: 'i-lucide-file-json', onSelect: () => downloadExport('json', true) },
    { label: `Export ${inSentence(typeTitle.value)} (CSV)`, icon: 'i-lucide-file-spreadsheet', onSelect: () => downloadExport('csv', true) },
    { label: `Export ${inSentence(typeTitle.value)} (Markdown ZIP)`, icon: 'i-lucide-file-text', onSelect: () => downloadExport('markdown', true) },
  ]]),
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
    (row.typeSlug ?? typeSlug.value) === 'post' ? `/blog/${row.slug}` : null,
    (row.typeSlug ?? typeSlug.value) === 'event' ? `/events/${row.slug}` : null,
    row.slug === 'home' ? '/' : null,
  ].filter((p): p is string => Boolean(p))
  for (const p of candidates) {
    if (map[p] !== undefined) return map[p]!
  }
  return 0
}
const currentType = computed(() => typesData.value?.types.find(t => t.slug === typeSlug.value))
const typeTitle = computed(() => isAllTypes.value ? 'All content' : currentType.value?.name ?? `${typeSlug.value.charAt(0).toUpperCase()}${typeSlug.value.slice(1)}s`)
const typeSingular = computed(() => isAllTypes.value ? 'item' : inSentence(currentType.value?.singularName ?? typeSlug.value))
// What "New …" can make: the listed type, or with every type listed, a page plus a menu of the rest.
const canCreate = (slug: string) => (slug === 'product' ? siteRole.can('editor') : siteRole.can('author'))
const newTypeItems = computed(() => (typesData.value?.types ?? [])
  .filter(t => t.slug !== 'page' && canCreate(t.slug))
  .map(t => ({ label: `New ${inSentence(t.singularName)}`, icon: 'i-lucide-plus', to: `/admin/content/new?type=${t.slug}` })))

useHead({ title: typeTitle })
const typeOptions = computed(() =>
  (typesData.value?.types ?? [])
    .filter(t => t.slug !== 'product' || siteRole.can('editor'))
    .map(t => ({ label: t.name, value: t.slug })),
)
const typeMenu = computed(() => [{ label: 'All types', value: ALL_TYPES }, ...typeOptions.value])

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
// Kept in the address (?status=draft), so Back and a shared link keep it (QA GAP-004).
const statusFilter = ref<string>(typeof route.query.status === 'string' && route.query.status ? route.query.status : 'all')
watch(statusFilter, (v) => {
  if ((route.query.status ?? 'all') === v) return
  const { status: _status, ...rest } = route.query
  router.replace({ query: v === 'all' ? rest : { ...rest, status: v } })
})
// Author: anyone, "Mine" (the signed-in person) or one person (?author=<user id>).
const { user: sessionUser } = useUserSession()
const authorFilter = ref<string>(typeof route.query.author === 'string' && route.query.author ? route.query.author : 'all')
const authorId = computed(() => authorFilter.value === 'mine' ? (sessionUser.value?.id ?? '') : authorFilter.value === 'all' ? '' : authorFilter.value)
// "Clear the search" when nothing matches: every filter, not only the words typed.
function clearFilters() {
  search.value = ''
  searchTerm.value = ''
  statusFilter.value = 'all'
  authorFilter.value = 'all'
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
  { label: 'Trash', value: 'trashed' },
]
// The Trash is its own view: trashed items never show under "Any status".
const inTrash = computed(() => statusFilter.value === 'trashed')
/** Days until the nightly prune deletes a trashed item for good (content-trash.ts, 30 days). */
function trashDaysLeft(row: ContentListItem): number | null {
  if (!row.trashedAt) return null
  const ends = new Date(row.trashedAt).getTime() + TRASH_DAYS * 86_400_000
  return Math.max(0, Math.ceil((ends - Date.now()) / 86_400_000))
}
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
  if (authorId.value) q.author = authorId.value
  return q
}

const { data: items, refresh: refreshFirstPage, status: listStatus } = await useFetch<ContentListResponse>(
  () => '/api/v1/content',
  {
    query: computed(() => listQuery(1)),
    watch: [selectedLocale, typeSlug, termFilter, searchTerm, statusFilter, authorFilter, sort],
  }
)
const total = computed(() => items.value?.total ?? accumulated.value.length)
const filtered = computed(() => Boolean(searchTerm.value) || statusFilter.value !== 'all' || authorFilter.value !== 'all' || Boolean(termFilter.value) || selectedLocale.value !== 'all')
// The page-1 answer lists everyone who wrote one of these; keep the last list while the
// next loads, and keep a chosen person listed even if the answer leaves them out.
const knownAuthors = ref<Array<{ id: string; name: string }>>([])
watch(items, (val) => { if (val?.authors) knownAuthors.value = val.authors }, { immediate: true })
const authorOptions = computed(() => [
  { label: 'Anyone', value: 'all' },
  { label: 'Mine', value: 'mine' },
  ...knownAuthors.value
    .filter(a => a.id !== sessionUser.value?.id)
    .map(a => ({ label: a.name || 'No name', value: a.id })),
])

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
  trashed: 'error',
}

// On a phone, Author, Views and Updated give way so the table fits without sideways
// scrolling (QA GAP-006).
const wideOnly = { class: { th: 'hidden md:table-cell', td: 'hidden md:table-cell' } }
const columns = computed(() => [
  ...(canBulk.value ? [{ id: 'select', header: 'Select' }] : []),
  { accessorKey: 'title', header: 'Title' },
  ...(isAllTypes.value ? [{ id: 'type', header: 'Type', meta: wideOnly }] : []),
  ...(typeSlug.value === 'event' ? [{ accessorKey: 'eventStartAt', header: 'When' }] : []),
  ...(typeSlug.value === 'product' ? [{ id: 'price', header: 'Price' }, { id: 'stock', header: 'Stock' }] : []),
  { accessorKey: 'authorName', header: 'Author', meta: wideOnly },
  { accessorKey: 'status', header: 'Status' },
  ...(pageViewsData.value?.readable ? [{ id: 'views', header: 'Views (30d)', meta: wideOnly }] : []),
  { accessorKey: 'updatedAt', header: 'Updated', meta: wideOnly },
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

const BULK_DONE: Record<BulkAction, string> = {
  published: 'published',
  draft: 'moved to drafts',
  review: 'sent for review',
  archived: 'archived',
  trash: 'moved to the Trash',
  restore: 'restored as drafts',
  purge: 'deleted for good',
}
type BulkAction = 'published' | 'draft' | 'review' | 'archived' | 'trash' | 'restore' | 'purge'

async function bulk(action: BulkAction) {
  const ids = [...selected.value]
  if (!ids.length) return
  if (action === 'purge') {
    const ok = await confirm({
      title: `Delete ${ids.length} item${ids.length === 1 ? '' : 's'} for good?`,
      description: 'Each is deleted with its translations, comments and history. This can\'t be undone.',
      confirmLabel: 'Delete for good',
    })
    if (!ok) return
  }
  const done = await run(async () => {
    const failed: string[] = []
    for (const id of ids) {
      const url: string = `/api/v1/content/${id}`
      try {
        if (action === 'trash') await $fetch<Record<string, unknown>>(url, { method: 'DELETE' })
        else if (action === 'purge') await $fetch<Record<string, unknown>>(url, { method: 'DELETE', query: { permanent: '1' } })
        else if (action === 'restore') await $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { restore: true } })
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
    // Moving to the Trash gets its own toast below, with Undo.
    successTitle: n => action === 'trash' ? undefined : `${n} item${n === 1 ? '' : 's'} ${BULK_DONE[action]}`,
    errorTitle: 'Some items weren\'t changed',
  })
  // Undo for a bulk move to the Trash (QA GAP-004). Restoring gives drafts back at their old
  // addresses, the same as Restore in the Trash, so the button says so.
  if (action === 'trash' && done) {
    useToast().add({
      title: `${done} item${done === 1 ? '' : 's'} moved to the Trash`,
      description: `You can restore ${done === 1 ? 'it' : 'them'} from the Trash for ${TRASH_DAYS} days.`,
      color: 'success',
      actions: [{
        label: 'Undo (restore as drafts)',
        onClick: () => { selected.value = new Set(ids); void bulk('restore') },
      }],
    })
  }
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
// Deleting moves an item to the Trash (content-trash.ts): nothing to type, it can be restored.
// A live page first asks what its address should do (SEO audit C2): people and search
// engines may have it bookmarked or linked.
const trashTarget = ref<ContentListItem | null>(null)
const trashModalOpen = ref(false)
const trashChoice = ref<'404' | 'redirect' | '410'>('404')
const trashRedirect = ref('')
const trashChoices = [
  { value: 'redirect', label: 'Send visitors to another page', description: 'A permanent (301) redirect. Best when something else replaces it: search engines pass its ranking on.' },
  { value: '410', label: "Tell search engines it's gone for good", description: '410 Gone: it drops out of search results faster than a plain "not found".' },
  { value: '404', label: 'Nothing for now', description: 'Its address shows "Page not found". You can add a redirect later under SEO → Redirects.' },
]
const trashRedirectProblem = computed(() => {
  if (trashChoice.value !== 'redirect') return null
  const v = trashRedirect.value.trim()
  if (!v) return 'Enter the address to send visitors to.'
  if ((v.startsWith('/') && !v.startsWith('//')) || /^https?:\/\/[^/]/i.test(v)) return null
  return 'Start with / for a page on this site, or https:// for another site.'
})

async function moveToTrash(row: ContentListItem) {
  if (row.status === 'published') {
    trashTarget.value = row
    trashChoice.value = '404'
    trashRedirect.value = ''
    trashModalOpen.value = true
    return
  }
  await trashItem(row)
}

async function confirmTrash() {
  const row = trashTarget.value
  if (!row || trashRedirectProblem.value) return
  const query: Record<string, string> = trashChoice.value === 'redirect' ? { redirect: trashRedirect.value.trim() } : trashChoice.value === '410' ? { gone: '1' } : {}
  await trashItem(row, query)
  trashModalOpen.value = false
}

async function trashItem(row: ContentListItem, query: Record<string, string> = {}) {
  const contentUrl: string = `/api/v1/content/${row.id}`
  await run(async () => {
    await $fetch<Record<string, unknown>>(contentUrl, { method: 'DELETE', query })
    await refresh()
  }, {
    key: `trash:${row.id}`,
    successTitle: `Moved to the Trash. You can restore it from there for ${TRASH_DAYS} days.`,
    errorTitle: "Couldn't move it to the Trash",
  })
}

async function restore(row: ContentListItem) {
  const contentUrl: string = `/api/v1/content/${row.id}`
  await run(async () => {
    const res = await $fetch<{ slug: string, slugChanged: boolean }>(contentUrl, { method: 'PATCH', body: { restore: true } })
    await refresh()
    return res
  }, {
    key: `restore:${row.id}`,
    successTitle: res => res.slugChanged
      ? `Restored as a draft at /${res.slug} (its old address is used by another page now)`
      : 'Restored as a draft',
    errorTitle: "Couldn't restore it",
  })
}

async function deleteForGood(row: ContentListItem) {
  const ok = await confirm({
    title: 'Delete this for good?',
    description: `"${row.title}" is deleted with its translations, comments and history. This can't be undone.`,
    confirmLabel: 'Delete for good',
  })
  if (!ok) return
  const contentUrl: string = `/api/v1/content/${row.id}`
  await run(async () => {
    await $fetch<Record<string, unknown>>(contentUrl, { method: 'DELETE', query: { permanent: '1' } })
    await refresh()
  }, { key: `purge:${row.id}`, successTitle: 'Deleted for good', errorTitle: "Couldn't delete it" })
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-3 min-w-0">
        <h1 class="text-xl font-bold text-gray-900 dark:text-white">{{ typeTitle }}</h1>
        <!-- Every content type, custom ones included (they have no menu entry of their own). -->
        <USelect
          v-if="typeOptions.length > 1"
          :model-value="typeSlug"
          :items="typeMenu"
          size="sm"
          class="w-40"
          aria-label="Content type"
          @update:model-value="(v: string) => router.push({ query: v === ALL_TYPES ? {} : { type: v } })"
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
        <UFieldGroup v-if="isAllTypes && canCreate('page')">
          <UButton to="/admin/content/new?type=page" icon="i-lucide-plus">New page</UButton>
          <UDropdownMenu v-if="newTypeItems.length" :items="newTypeItems">
            <UButton icon="i-lucide-chevron-down" aria-label="New something else" />
          </UDropdownMenu>
        </UFieldGroup>
        <UButton v-else-if="!isAllTypes && canCreate(typeSlug)" :to="`/admin/content/new?type=${typeSlug}`" icon="i-lucide-plus">
          New {{ typeSingular }}
        </UButton>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <UInput v-model="search" icon="i-lucide-search" placeholder="Find by title or address…" size="sm" class="w-full sm:w-64" aria-label="Find by title or address" />
      <USelect v-model="statusFilter" :items="statusOptions" size="sm" class="w-36" aria-label="Status" />
      <USelect v-model="authorFilter" :items="authorOptions" size="sm" class="w-40" aria-label="Author" />
      <USelect v-model="sort" :items="sortOptions" size="sm" class="w-44" aria-label="Sort" />
      <span class="text-xs text-gray-500 ml-auto">{{ total }} {{ total === 1 ? typeSingular : inSentence(typeTitle) }}{{ filtered ? ' found' : '' }}</span>
    </div>

    <!-- Floats over the page instead of pushing the rows down, so the next tick lands on the
         row it was aimed at (QA GAP-004). -->
    <div v-if="selected.size" class="fixed bottom-4 inset-x-4 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 z-40 flex flex-wrap items-center gap-2 rounded-lg border border-primary-200 dark:border-primary-900 bg-white dark:bg-gray-900 shadow-lg px-3 py-2" data-testid="bulk-bar">
      <span class="text-sm font-medium text-gray-900 dark:text-white">{{ selected.size }} selected</span>
      <template v-if="inTrash">
        <UButton size="xs" variant="soft" icon="i-lucide-undo-2" :loading="isRunning('bulk')" @click="bulk('restore')">Restore</UButton>
        <UButton size="xs" variant="soft" color="error" icon="i-lucide-trash-2" :loading="isRunning('bulk')" @click="bulk('purge')">Delete for good</UButton>
      </template>
      <template v-else>
        <UButton size="xs" variant="soft" icon="i-lucide-globe" :loading="isRunning('bulk')" @click="bulk('published')">Publish</UButton>
        <UButton size="xs" variant="soft" color="neutral" icon="i-lucide-file-pen" :loading="isRunning('bulk')" @click="bulk('draft')">Move to drafts</UButton>
        <UButton size="xs" variant="soft" color="neutral" icon="i-lucide-eye" :loading="isRunning('bulk')" @click="bulk('review')">Send for review</UButton>
        <UButton size="xs" variant="soft" color="neutral" icon="i-lucide-archive" :loading="isRunning('bulk')" @click="bulk('archived')">Archive</UButton>
        <UButton size="xs" variant="soft" color="neutral" icon="i-lucide-tag" :loading="isRunning('bulk-tags')" @click="openBulkTag">Tag</UButton>
        <UButton size="xs" variant="soft" color="error" icon="i-lucide-trash-2" :loading="isRunning('bulk')" @click="bulk('trash')">Move to Trash</UButton>
      </template>
      <UButton size="xs" variant="ghost" color="neutral" class="ml-auto" @click="toggleAll(false)">Clear</UButton>
    </div>

    <p v-if="inTrash" class="text-sm text-gray-500" data-testid="trash-note">
      Items stay in the Trash for {{ TRASH_DAYS }} days, then they're deleted for good. Restoring brings an item back as a draft.
    </p>

    <UCard>
      <p v-if="!accumulated.length && inTrash" class="text-sm text-gray-500 text-center py-8">The Trash is empty.</p>
      <p v-else-if="!accumulated.length && filtered" class="text-sm text-gray-500 text-center py-8">Nothing matches. <button type="button" class="text-primary-500 hover:underline" @click="clearFilters">Clear the search</button></p>
      <div v-else-if="!accumulated.length && listStatus !== 'pending'" class="text-center py-10 space-y-3">
        <UIcon name="i-lucide-file-text" class="w-10 h-10 mx-auto text-gray-400 opacity-50" />
        <p class="text-sm text-gray-500">{{ isAllTypes ? 'Nothing here yet.' : `No ${inSentence(typeTitle)} yet.` }}</p>
        <UButton
          v-if="canCreate(isAllTypes ? 'page' : typeSlug)"
          :to="`/admin/content/new?type=${isAllTypes ? 'page' : typeSlug}`"
          size="sm"
          icon="i-lucide-plus"
        >
          New {{ isAllTypes ? 'page' : typeSingular }}
        </UButton>
      </div>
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
        <template #type-cell="{ row }">
          <span class="text-sm text-gray-500">{{ row.original.typeName ?? row.original.typeSlug ?? '—' }}</span>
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
          <div v-if="row.original.status === 'trashed'" class="flex flex-col items-start gap-0.5">
            <UBadge color="error" variant="soft" size="xs">In Trash</UBadge>
            <span v-if="trashDaysLeft(row.original) !== null" class="text-[11px] text-gray-400">Deleted for good in {{ trashDaysLeft(row.original) }} day{{ trashDaysLeft(row.original) === 1 ? '' : 's' }}</span>
          </div>
          <UBadge v-else :color="statusColor[row.original.status] ?? 'neutral'" variant="soft" size="xs" class="capitalize">
            {{ row.original.status }}
          </UBadge>
        </template>

        <template #updatedAt-cell="{ row }">
          <span class="text-sm text-gray-400">
            {{ formatLocalDate(row.original.updatedAt) }}
          </span>
        </template>

        <template #actions-cell="{ row }">
          <div v-if="row.original.status === 'trashed'" class="flex items-center gap-1 justify-end">
            <UButton v-if="siteRole.can('editor')" variant="ghost" size="xs" icon="i-lucide-undo-2" :loading="isRunning(`restore:${row.original.id}`)" :aria-label="`Restore ${row.original.title}`" @click="restore(row.original)">Restore</UButton>
            <UButton v-if="siteRole.can('editor')" variant="ghost" size="xs" icon="i-lucide-trash-2" color="error" :loading="isRunning(`purge:${row.original.id}`)" :aria-label="`Delete ${row.original.title} for good`" @click="deleteForGood(row.original)" />
          </div>
          <div v-else class="flex items-center gap-1 justify-end">
            <UButton :to="`/admin/content/${row.original.id}`" variant="ghost" size="xs" icon="i-lucide-pencil" :aria-label="`Edit ${row.original.title}`" />
            <UButton v-if="siteRole.can('author')" variant="ghost" size="xs" icon="i-lucide-copy" :loading="isRunning(`dup:${row.original.id}`)" :aria-label="`Duplicate ${row.original.title}`" @click="duplicate(row.original)" />
            <UButton v-if="siteRole.can('editor')" variant="ghost" size="xs" icon="i-lucide-trash-2" color="error" :loading="isRunning(`trash:${row.original.id}`)" :aria-label="`Move ${row.original.title} to the Trash`" @click="moveToTrash(row.original)" />
          </div>
        </template>
      </UTable>
      <div v-if="hasMore" class="flex justify-center pt-3">
        <UButton variant="outline" color="neutral" size="sm" :loading="loadingMore" @click="loadMore">
          Load more
        </UButton>
      </div>
    </UCard>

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

    <!-- Moving a live page to the Trash: what should its address do? -->
    <UModal
      v-model:open="trashModalOpen"
      :title="`Move “${trashTarget?.title ?? ''}” to the Trash`"
    >
      <template #body>
        <div class="space-y-4" data-testid="trash-address-choice">
          <p class="text-sm text-gray-600 dark:text-gray-300">
            This page is live<template v-if="trashTarget?.path"> at <code>{{ trashTarget.path }}</code></template>. People and search engines may have that address saved or linked. What should it do?
          </p>
          <URadioGroup v-model="trashChoice" :items="trashChoices" />
          <UFormField v-if="trashChoice === 'redirect'" label="Send visitors to" :error="trashRedirect.trim() ? trashRedirectProblem ?? undefined : undefined">
            <UInput v-model="trashRedirect" placeholder="/new-page" class="w-full" data-testid="trash-redirect-input" />
          </UFormField>
          <p class="text-xs text-gray-400">Restoring the page later removes this rule, so its address works again.</p>
        </div>
      </template>
      <template #footer>
        <UButton variant="ghost" @click="trashModalOpen = false">Cancel</UButton>
        <UButton
          color="error"
          :loading="trashTarget ? isRunning(`trash:${trashTarget.id}`) : false"
          :disabled="!!trashRedirectProblem"
          @click="confirmTrash"
        >
          Move to Trash
        </UButton>
      </template>
    </UModal>
  </div>
</template>
