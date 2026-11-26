<script setup lang="ts">
import { computed } from 'vue'
import type { SpacingValue } from '../types'
import { spacingToCss } from '../utils/spacing'
import { safeHref } from '../utils/sanitize-html'
import { normalizeImageValue, type ImageFieldValue } from '../utils/json'
import NuxImage from './NuxImage.vue'

const props = withDefaults(defineProps<{
  url?: string
  title?: string
  description?: string
  cover?: string | ImageFieldValue
  showDownload?: boolean
  padding?: SpacingValue
}>(), {
  url: '',
  title: '',
  description: '',
  cover: '',
  showDownload: false,
  padding: undefined,
})

const paddingStyle = computed(() => ({ padding: spacingToCss(props.padding, '16px 24px') }))
const audioUrl = computed(() => {
  const raw = props.url?.trim()
  if (!raw) return ''
  const safe = safeHref(raw)
  return safe === '#' ? '' : safe
})
const coverUrl = computed(() => normalizeImageValue(props.cover).url)
</script>

<template>
  <div :style="paddingStyle">
    <div
      v-if="audioUrl"
      class="canvas-audio mx-auto max-w-3xl rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 p-4 sm:p-5 flex flex-col sm:flex-row items-start sm:items-center gap-4"
    >
      <NuxImage
        v-if="coverUrl"
        :src="coverUrl"
        :alt="title || 'Audio cover'"
        :width="80"
        :height="80"
        fit="cover"
        class="w-16 h-16 sm:w-20 sm:h-20 rounded-lg object-cover shrink-0"
      />
      <div class="flex-1 min-w-0 w-full space-y-2">
        <div v-if="title || description" class="space-y-0.5">
          <p v-if="title" class="font-semibold text-gray-900 dark:text-white truncate">{{ title }}</p>
          <p v-if="description" class="text-sm text-gray-500 dark:text-gray-400">{{ description }}</p>
        </div>
        <audio :src="audioUrl" controls preload="metadata" class="w-full" />
        <div v-if="showDownload" class="pt-0.5">
          <a
            :href="audioUrl"
            download
            class="inline-flex items-center gap-1.5 text-xs font-medium text-primary-600 dark:text-primary-400 hover:underline"
          >
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3" />
            </svg>
            Download audio
          </a>
        </div>
      </div>
    </div>

    <div
      v-else
      class="mx-auto max-w-3xl flex flex-col items-center justify-center rounded-xl border border-dashed border-gray-300 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/50 py-8 px-4 text-gray-400"
    >
      <svg class="w-8 h-8 mb-2 opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M9 19V6l12-3v13M9 19a2 2 0 11-4 0 2 2 0 014 0zm12-3a2 2 0 11-4 0 2 2 0 014 0z" />
      </svg>
      <p class="text-sm">Choose an audio file from the library or paste an audio URL</p>
    </div>
  </div>
</template>
