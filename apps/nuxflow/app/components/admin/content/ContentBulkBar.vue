<script setup lang="ts">
// The bar for selected rows on the content list (useContentBulkActions). Floats over the
// page instead of pushing the rows down, so the next tick lands on the row it was aimed at
// (QA GAP-004).
import type { ContentBulkAction } from '~/utils/content-list'

defineProps<{
  count: number
  /** In the Trash the choices are Restore and Delete for good. */
  inTrash: boolean
  busy: boolean
  tagging: boolean
}>()

defineEmits<{
  bulk: [action: ContentBulkAction]
  tag: []
  clear: []
}>()
</script>

<template>
  <div class="fixed bottom-4 inset-x-4 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 z-40 flex flex-wrap items-center gap-2 rounded-lg border border-primary-200 dark:border-primary-900 bg-white dark:bg-gray-900 shadow-lg px-3 py-2" data-testid="bulk-bar">
    <span class="text-sm font-medium text-gray-900 dark:text-white">{{ count }} selected</span>
    <template v-if="inTrash">
      <UButton size="xs" variant="soft" icon="i-lucide-undo-2" :loading="busy" @click="$emit('bulk', 'restore')">Restore</UButton>
      <UButton size="xs" variant="soft" color="error" icon="i-lucide-trash-2" :loading="busy" @click="$emit('bulk', 'purge')">Delete for good</UButton>
    </template>
    <template v-else>
      <UButton size="xs" variant="soft" icon="i-lucide-globe" :loading="busy" @click="$emit('bulk', 'published')">Publish</UButton>
      <UButton size="xs" variant="soft" color="neutral" icon="i-lucide-file-pen" :loading="busy" @click="$emit('bulk', 'draft')">Move to drafts</UButton>
      <UButton size="xs" variant="soft" color="neutral" icon="i-lucide-eye" :loading="busy" @click="$emit('bulk', 'review')">Send for review</UButton>
      <UButton size="xs" variant="soft" color="neutral" icon="i-lucide-archive" :loading="busy" @click="$emit('bulk', 'archived')">Archive</UButton>
      <UButton size="xs" variant="soft" color="neutral" icon="i-lucide-tag" :loading="tagging" @click="$emit('tag')">Tag</UButton>
      <UButton size="xs" variant="soft" color="error" icon="i-lucide-trash-2" :loading="busy" @click="$emit('bulk', 'trash')">Move to Trash</UButton>
    </template>
    <UButton size="xs" variant="ghost" color="neutral" class="ml-auto" @click="$emit('clear')">Clear</UButton>
  </div>
</template>
