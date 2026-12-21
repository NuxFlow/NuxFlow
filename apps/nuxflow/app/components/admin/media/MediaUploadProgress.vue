<script setup lang="ts">
// The upload under way (or just finished), a bar per file (useMediaUpload).
import type { UploadRow } from '~/composables/useMediaUpload'

defineProps<{
  rows: UploadRow[]
  uploading: boolean
  summary: { finished: number; total: number }
}>()

defineEmits<{ hide: [] }>()

function rowStatus(row: UploadRow): string {
  switch (row.state) {
    case 'waiting': return 'Waiting'
    case 'sending': return `${Math.round(row.fraction * 100)}% of ${formatBytes(row.size)}`
    case 'processing': return 'Saving…'
    case 'done': return 'Done'
    default: return row.error ?? ''
  }
}
</script>

<template>
  <div class="rounded-xl border border-gray-200 dark:border-gray-800 p-3 space-y-2" data-testid="upload-progress" aria-live="polite">
    <div class="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
      <span>{{ uploading ? 'Uploading…' : 'Finished' }} {{ summary.finished }} of {{ summary.total }} done</span>
      <UButton v-if="!uploading" size="xs" variant="ghost" color="neutral" label="Hide" @click="$emit('hide')" />
    </div>
    <ul class="space-y-1.5 max-h-48 overflow-y-auto">
      <li v-for="row in rows" :key="row.key" class="text-xs">
        <div class="flex items-center justify-between gap-2">
          <span class="truncate" :title="row.name">{{ row.name }}</span>
          <span class="shrink-0 tabular-nums" :class="row.state === 'failed' ? 'text-red-500' : 'text-gray-500 dark:text-gray-400'">
            {{ rowStatus(row) }}
          </span>
        </div>
        <UProgress v-if="row.state === 'sending' || row.state === 'processing'" :model-value="row.state === 'processing' ? null : Math.round(row.fraction * 100)" size="xs" class="mt-1" />
      </li>
    </ul>
  </div>
</template>
