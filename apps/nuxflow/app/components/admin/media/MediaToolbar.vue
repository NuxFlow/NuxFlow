<script setup lang="ts">
// Finding, filtering and ordering the media library, and the grid/list switch (useMediaLibrary).
import { MEDIA_KIND_OPTIONS, MEDIA_SORT_OPTIONS } from '~/composables/useMediaLibrary'

defineProps<{
  /** "1–60 of 240", or '' with no files. */
  pageRangeText: string
}>()

const search = defineModel<string>('search', { required: true })
const kind = defineModel<'all' | 'image' | 'video' | 'audio' | 'document'>('kind', { required: true })
const sort = defineModel<'newest' | 'oldest' | 'name' | 'largest'>('sort', { required: true })
const viewMode = defineModel<'grid' | 'list'>('viewMode', { required: true })
</script>

<template>
  <div class="flex flex-wrap items-center gap-2">
    <UInput v-model="search" icon="i-lucide-search" placeholder="Find by name, alt text or caption…" size="sm" class="w-64" aria-label="Find files" />
    <USelect v-model="kind" :items="MEDIA_KIND_OPTIONS" size="sm" class="w-36" aria-label="Kind of file" />
    <USelect v-model="sort" :items="MEDIA_SORT_OPTIONS" size="sm" class="w-40" aria-label="Sort" />
    <div class="ml-auto flex items-center gap-2">
      <span v-if="pageRangeText" class="text-xs text-gray-500 tabular-nums">{{ pageRangeText }}</span>
      <div class="inline-flex rounded-lg border border-gray-200 dark:border-gray-700 p-0.5" role="group" aria-label="Library view">
        <UButton
          size="xs"
          :variant="viewMode === 'grid' ? 'soft' : 'ghost'"
          :color="viewMode === 'grid' ? 'primary' : 'neutral'"
          icon="i-lucide-layout-grid"
          aria-label="Grid view"
          :aria-pressed="viewMode === 'grid'"
          @click="viewMode = 'grid'"
        />
        <UButton
          size="xs"
          :variant="viewMode === 'list' ? 'soft' : 'ghost'"
          :color="viewMode === 'list' ? 'primary' : 'neutral'"
          icon="i-lucide-list"
          aria-label="List view"
          :aria-pressed="viewMode === 'list'"
          @click="viewMode = 'list'"
        />
      </div>
    </div>
  </div>
</template>
