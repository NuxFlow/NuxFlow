<script setup lang="ts">
// The media library as a list with type, size and date. Selection boxes and dragging are editor+.
import { mediaThumbUrl, type MediaItem } from '#shared/lib/media-types'

defineProps<{
  files: MediaItem[]
  selectedIds: Set<string>
  canManage: boolean
}>()

defineEmits<{
  open: [file: MediaItem]
  toggle: [id: string]
  dragstart: [event: DragEvent, file: MediaItem]
  copy: [url: string]
}>()
</script>

<template>
  <div class="rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 overflow-x-auto">
    <table class="w-full text-sm">
      <thead>
        <tr class="border-b border-gray-100 dark:border-gray-800 text-left text-xs text-gray-500">
          <th v-if="canManage" class="w-8 py-2.5 pl-3" />
          <th class="py-2.5 px-3 font-medium">File</th>
          <th class="py-2.5 px-3 font-medium">Type</th>
          <th class="py-2.5 px-3 font-medium">Dimensions</th>
          <th class="py-2.5 px-3 font-medium">Size</th>
          <th class="py-2.5 px-3 font-medium">Added</th>
          <th class="py-2.5 pr-3 text-right font-medium">Actions</th>
        </tr>
      </thead>
      <tbody class="divide-y divide-gray-100 dark:divide-gray-800">
        <tr
          v-for="file in files"
          :key="file.id"
          :draggable="canManage"
          class="cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors"
          :class="selectedIds.has(file.id) ? 'bg-primary-50/40 dark:bg-primary-950/20' : ''"
          @click="$emit('open', file)"
          @dragstart="$emit('dragstart', $event, file)"
        >
          <td v-if="canManage" class="py-2 pl-3" @click.stop>
            <input type="checkbox" class="rounded" :checked="selectedIds.has(file.id)" :aria-label="`Select ${file.originalName}`" @change="$emit('toggle', file.id)">
          </td>
          <td class="py-2 px-3">
            <div class="flex items-center gap-3 min-w-0">
              <div class="w-9 h-9 rounded bg-gray-100 dark:bg-gray-800 overflow-hidden shrink-0 flex items-center justify-center">
                <img v-if="file.mimeType.startsWith('image/')" :src="mediaThumbUrl(file)" :alt="file.altText || file.originalName" loading="lazy" class="w-full h-full object-cover">
                <UIcon v-else name="i-lucide-file" class="w-4 h-4 text-gray-400" />
              </div>
              <div class="min-w-0">
                <p class="font-medium text-gray-900 dark:text-white truncate max-w-xs">{{ file.originalName }}</p>
                <p v-if="file.altText" class="text-xs text-gray-400 truncate max-w-xs">{{ file.altText }}</p>
              </div>
            </div>
          </td>
          <td class="py-2 px-3 text-xs text-gray-500 whitespace-nowrap">{{ file.mimeType }}</td>
          <td class="py-2 px-3 text-xs text-gray-500 tabular-nums whitespace-nowrap">{{ file.width && file.height ? `${file.width} × ${file.height}` : '—' }}</td>
          <td class="py-2 px-3 text-xs text-gray-500 tabular-nums whitespace-nowrap">{{ formatBytes(file.size) }}</td>
          <td class="py-2 px-3 text-xs text-gray-400 whitespace-nowrap">{{ formatLocalDate(file.createdAt) }}</td>
          <td class="py-2 pr-3 text-right whitespace-nowrap" @click.stop>
            <UButton
              size="xs"
              variant="ghost"
              color="neutral"
              icon="i-lucide-copy"
              :aria-label="`Copy the link to ${file.originalName}`"
              title="Copy link"
              @click="$emit('copy', file.url)"
            />
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
