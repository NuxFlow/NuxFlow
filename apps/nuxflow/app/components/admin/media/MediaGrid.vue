<script setup lang="ts">
// The media library as a grid of thumbnails. Selection boxes and dragging are editor+.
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
  <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
    <div
      v-for="file in files"
      :key="file.id"
      :draggable="canManage"
      class="group relative aspect-square rounded-lg overflow-hidden bg-gray-100 dark:bg-gray-800 border cursor-pointer"
      :class="selectedIds.has(file.id) ? 'border-primary-500 ring-2 ring-primary-500' : 'border-gray-200 dark:border-gray-700'"
      @click="$emit('open', file)"
      @dragstart="$emit('dragstart', $event, file)"
    >
      <label
        v-if="canManage"
        class="absolute top-1.5 left-1.5 z-10 rounded bg-white/90 dark:bg-gray-900/90 p-1 leading-none"
        :class="selectedIds.size ? '' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'"
        @click.stop
      >
        <input type="checkbox" class="rounded" :checked="selectedIds.has(file.id)" :aria-label="`Select ${file.originalName}`" @change="$emit('toggle', file.id)">
      </label>
      <img
        v-if="file.mimeType.startsWith('image/')"
        :src="mediaThumbUrl(file)"
        :alt="file.altText || file.originalName"
        loading="lazy"
        class="w-full h-full object-cover"
      >
      <div v-else class="w-full h-full flex flex-col items-center justify-center gap-1 p-2">
        <UIcon name="i-lucide-file" class="w-8 h-8 text-gray-400" />
        <span class="text-xs text-gray-400 text-center truncate w-full">{{ file.originalName }}</span>
      </div>
      <div class="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity flex flex-col items-center justify-center gap-2 p-2">
        <span class="text-white text-xs text-center line-clamp-2 leading-tight">{{ file.originalName }}</span>
        <div class="flex gap-1">
          <UButton
            size="xs"
            variant="solid"
            color="neutral"
            icon="i-lucide-copy"
            :aria-label="`Copy the link to ${file.originalName}`"
            title="Copy link"
            @click.stop="$emit('copy', file.url)"
          />
        </div>
      </div>
    </div>
  </div>
</template>
