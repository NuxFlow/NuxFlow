<script setup lang="ts">
// The content list. Its filters and rows are useContentList(), selecting and bulk changes
// useContentBulkActions(), each row's buttons useContentRowActions(); the table and the
// boxes are components/admin/content/.
import { SITE_LANGUAGES } from '#shared/lib/site-locale'
import type { ContentTypesResponse } from '#shared/lib/content-type-types'
import { TRASH_DAYS } from '#shared/lib/content-trash'
import { ALL_CONTENT_TYPES, CONTENT_SORT_OPTIONS, CONTENT_STATUS_OPTIONS } from '~/utils/content-list'
definePageMeta({ layout: 'admin', middleware: ['auth'] })

// Deleting content is editor+ (content/[id].delete.ts).
const siteRole = useSiteRole()
const isAdmin = computed(() => siteRole.can('admin'))
// Publishing and deleting are editor actions, so selecting rows is too.
const canBulk = computed(() => siteRole.can('editor'))

const list = useContentList()
const {
  typeSlug, isAllTypes, showType, selectedLocale, termFilter, termFilterName, clearTermFilter,
  search, statusFilter, inTrash, authorFilter, authorOptions, sort, filtered, clearFilters,
  items, listStatus, accumulated, hasMore, loadingMore, total, loadMore, refresh,
} = list

// The type's own names (Admin → Content types), so a site's "Properties" reads right; the
// key with an "s" while they load.
const { data: typesData } = useFetch<ContentTypesResponse>('/api/v1/content-types', { server: false })
const pageViewsUrl: string = '/api/v1/analytics/pages'
const { data: pageViewsData } = useFetch<{ readable: boolean; viewsByPath: Record<string, number> }>(pageViewsUrl, { server: false, lazy: true })
const viewsByPath = computed(() => (pageViewsData.value?.readable ? pageViewsData.value.viewsByPath : null))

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
const typeMenu = computed(() => [{ label: 'All types', value: ALL_CONTENT_TYPES }, ...typeOptions.value])
const localeOptions = [{ label: 'All Languages', value: 'all' }, ...SITE_LANGUAGES]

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

const siteTimeZone = await useSiteTimeZone()
await list.ready

const action = useAdminAction()
const { isRunning } = action
const {
  selected, allSelected, toggle, toggleAll, bulk,
  bulkTagOpen, bulkTagMode, bulkTagTaxonomies, bulkTagTermIds, bulkTagLoading,
  openBulkTag, toggleBulkTagTerm, applyBulkTags,
} = useContentBulkActions({ action, rows: accumulated, items, refresh })
const {
  duplicate, moveToTrash, confirmTrash, restore, deleteForGood,
  trashTarget, trashModalOpen, trashChoice, trashRedirect, trashProblem,
} = useContentRowActions({ action, refresh })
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
          @update:model-value="(v: string) => showType(v)"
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
      <USelect v-model="statusFilter" :items="CONTENT_STATUS_OPTIONS" size="sm" class="w-36" aria-label="Status" />
      <USelect v-model="authorFilter" :items="authorOptions" size="sm" class="w-40" aria-label="Author" />
      <USelect v-model="sort" :items="CONTENT_SORT_OPTIONS" size="sm" class="w-44" aria-label="Sort" />
      <span class="text-xs text-gray-500 ml-auto">{{ total }} {{ total === 1 ? typeSingular : inSentence(typeTitle) }}{{ filtered ? ' found' : '' }}</span>
    </div>

    <AdminContentBulkBar
      v-if="selected.size"
      :count="selected.size"
      :in-trash="inTrash"
      :busy="isRunning('bulk')"
      :tagging="isRunning('bulk-tags')"
      @bulk="bulk"
      @tag="openBulkTag"
      @clear="toggleAll(false)"
    />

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
      <AdminContentTable
        v-else
        :rows="accumulated"
        :type-slug="typeSlug"
        :is-all-types="isAllTypes"
        :time-zone="siteTimeZone"
        :views-by-path="viewsByPath"
        :can-bulk="canBulk"
        :selected="selected"
        :all-selected="allSelected"
        :running="isRunning"
        @toggle="toggle"
        @toggle-all="toggleAll"
        @duplicate="duplicate"
        @trash="moveToTrash"
        @restore="restore"
        @delete-for-good="deleteForGood"
      />
      <div v-if="hasMore" class="flex justify-center pt-3">
        <UButton variant="outline" color="neutral" size="sm" :loading="loadingMore" @click="loadMore">
          Load more
        </UButton>
      </div>
    </UCard>

    <AdminContentBulkTagModal
      v-model:open="bulkTagOpen"
      v-model:mode="bulkTagMode"
      :count="selected.size"
      :taxonomies="bulkTagTaxonomies"
      :term-ids="bulkTagTermIds"
      :loading="bulkTagLoading"
      :applying="isRunning('bulk-tags')"
      @toggle-term="toggleBulkTagTerm"
      @apply="applyBulkTags"
    />

    <AdminContentTrashModal
      v-model:open="trashModalOpen"
      v-model:choice="trashChoice"
      v-model:redirect="trashRedirect"
      :target="trashTarget"
      :problem="trashProblem"
      :busy="trashTarget ? isRunning(`trash:${trashTarget.id}`) : false"
      @confirm="confirmTrash"
    />
  </div>
</template>
