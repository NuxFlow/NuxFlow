<script setup lang="ts">
// The content list's table. Its columns follow the listed type (When for events, Price and
// Stock for products); the actions are useContentBulkActions() and useContentRowActions().
import type { ContentListItem } from '#shared/lib/content-list-types'
import { formatEventWhen } from '@nuxflow/canvas/events'
import { contentStatusColor, productPriceLabel, trashDaysLeft, viewsForRow } from '~/utils/content-list'

const props = defineProps<{
  rows: ContentListItem[]
  typeSlug: string
  isAllTypes: boolean
  timeZone: string
  /** Analytics' views by path, when this person can read them. */
  viewsByPath: Record<string, number> | null
  /** Selection boxes (editor+). */
  canBulk: boolean
  selected: Set<string>
  allSelected: boolean
  /** useAdminAction()'s isRunning, for the row buttons' spinners. */
  running: (key: string) => boolean
}>()

defineEmits<{
  toggle: [id: string, on: boolean]
  toggleAll: [on: boolean]
  duplicate: [row: ContentListItem]
  trash: [row: ContentListItem]
  restore: [row: ContentListItem]
  deleteForGood: [row: ContentListItem]
}>()

const siteRole = useSiteRole()

// On a phone, Author, Views and Updated give way so the table fits without sideways
// scrolling (QA GAP-006).
const wideOnly = { class: { th: 'hidden md:table-cell', td: 'hidden md:table-cell' } }
const columns = computed(() => [
  ...(props.canBulk ? [{ id: 'select', header: 'Select' }] : []),
  { accessorKey: 'title', header: 'Title' },
  ...(props.isAllTypes ? [{ id: 'type', header: 'Type', meta: wideOnly }] : []),
  ...(props.typeSlug === 'event' ? [{ accessorKey: 'eventStartAt', header: 'When' }] : []),
  ...(props.typeSlug === 'product' ? [{ id: 'price', header: 'Price' }, { id: 'stock', header: 'Stock' }] : []),
  { accessorKey: 'authorName', header: 'Author', meta: wideOnly },
  { accessorKey: 'status', header: 'Status' },
  ...(props.viewsByPath ? [{ id: 'views', header: 'Views (30d)', meta: wideOnly }] : []),
  { accessorKey: 'updatedAt', header: 'Updated', meta: wideOnly },
  { id: 'actions', header: actionsHeader },
])

function eventWhen(row: ContentListItem): string {
  return row.eventStartAt
    ? formatEventWhen({ eventStartAt: row.eventStartAt, eventEndAt: row.eventEndAt, eventAllDay: row.eventAllDay }, props.timeZone)
    : 'No date yet'
}

function views(row: ContentListItem): string {
  return props.viewsByPath ? viewsForRow(row, props.viewsByPath, props.typeSlug).toLocaleString() : '—'
}
</script>

<template>
  <UTable :data="rows" :columns="columns">
    <template #select-header>
      <UCheckbox :model-value="allSelected" aria-label="Select all" @update:model-value="(v: boolean | 'indeterminate') => $emit('toggleAll', v === true)" />
    </template>
    <template #select-cell="{ row }">
      <UCheckbox :model-value="selected.has(row.original.id)" :aria-label="`Select ${row.original.title}`" @update:model-value="(v: boolean | 'indeterminate') => $emit('toggle', row.original.id, v === true)" />
    </template>
    <template #authorName-cell="{ row }">
      <span class="text-sm text-gray-500 dark:text-gray-400">{{ row.original.authorName ?? '—' }}</span>
    </template>
    <template #views-cell="{ row }">
      <span class="text-sm tabular-nums text-gray-500 dark:text-gray-400">{{ views(row.original) }}</span>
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
      <UBadge v-else :color="contentStatusColor(row.original.status)" variant="soft" size="xs" class="capitalize">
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
        <UButton v-if="siteRole.can('editor')" variant="ghost" size="xs" icon="i-lucide-undo-2" :loading="running(`restore:${row.original.id}`)" :aria-label="`Restore ${row.original.title}`" @click="$emit('restore', row.original)">Restore</UButton>
        <UButton v-if="siteRole.can('editor')" variant="ghost" size="xs" icon="i-lucide-trash-2" color="error" :loading="running(`purge:${row.original.id}`)" :aria-label="`Delete ${row.original.title} for good`" @click="$emit('deleteForGood', row.original)" />
      </div>
      <div v-else class="flex items-center gap-1 justify-end">
        <UButton :to="`/admin/content/${row.original.id}`" variant="ghost" size="xs" icon="i-lucide-pencil" :aria-label="`Edit ${row.original.title}`" />
        <UButton v-if="siteRole.can('author')" variant="ghost" size="xs" icon="i-lucide-copy" :loading="running(`dup:${row.original.id}`)" :aria-label="`Duplicate ${row.original.title}`" @click="$emit('duplicate', row.original)" />
        <UButton v-if="siteRole.can('editor')" variant="ghost" size="xs" icon="i-lucide-trash-2" color="error" :loading="running(`trash:${row.original.id}`)" :aria-label="`Move ${row.original.title} to the Trash`" @click="$emit('trash', row.original)" />
      </div>
    </template>
  </UTable>
</template>
