<script setup lang="ts">
import { computed } from 'vue'
import type { SpacingValue } from '../types'
import { spacingToCss } from '../utils/spacing'
import { safeHref } from '../utils/sanitize-html'

const props = withDefaults(defineProps<{
  url?: string
  title?: string
  description?: string
  buttonLabel?: string
  fileMeta?: string
  embedPdf?: boolean
  padding?: SpacingValue
}>(), {
  url: '',
  title: '',
  description: '',
  buttonLabel: 'Download',
  fileMeta: '',
  embedPdf: false,
  padding: undefined,
})

const paddingStyle = computed(() => ({ padding: spacingToCss(props.padding, '16px 24px') }))

const fileUrl = computed(() => {
  const raw = props.url?.trim()
  if (!raw) return ''
  const safe = safeHref(raw)
  return safe === '#' ? '' : safe
})

const extension = computed(() => {
  if (!fileUrl.value) return ''
  const clean = fileUrl.value.split(/[?#]/)[0] ?? ''
  const m = /\.([a-z0-9]{1,6})$/i.exec(clean)
  return m ? m[1]!.toUpperCase() : ''
})

const isPdf = computed(() => extension.value === 'PDF')

const displayTitle = computed(() => {
  if (props.title?.trim()) return props.title.trim()
  if (!fileUrl.value) return ''
  const clean = fileUrl.value.split(/[?#]/)[0] ?? ''
  const seg = clean.split('/').filter(Boolean).pop() ?? ''
  try { return decodeURIComponent(seg) }
  catch { return seg }
})
</script>

<template>
  <div :style="paddingStyle">
    <div
      v-if="fileUrl"
      class="canvas-file mx-auto max-w-3xl rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 overflow-hidden"
    >
      <div class="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
        <div class="flex items-start gap-3.5 min-w-0 flex-1">
          <div class="w-11 h-11 rounded-lg bg-primary-50 dark:bg-primary-950/60 text-primary-600 dark:text-primary-400 flex items-center justify-center shrink-0 font-bold text-[11px] tracking-wide">
            <span v-if="extension">{{ extension }}</span>
            <svg v-else class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
            </svg>
          </div>
          <div class="min-w-0 space-y-0.5">
            <p class="font-semibold text-gray-900 dark:text-white break-words">{{ displayTitle || 'Download file' }}</p>
            <p v-if="description" class="text-sm text-gray-500 dark:text-gray-400">{{ description }}</p>
            <p v-if="fileMeta" class="text-xs text-gray-400">{{ fileMeta }}</p>
          </div>
        </div>

        <a
          :href="fileUrl"
          download
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-primary-600 hover:bg-primary-700 text-white text-sm font-medium transition-colors shrink-0"
        >
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3" />
          </svg>
          {{ buttonLabel || 'Download' }}
        </a>
      </div>

      <iframe
        v-if="embedPdf && isPdf"
        :src="fileUrl"
        :title="displayTitle || 'PDF preview'"
        class="w-full h-[600px] border-t border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-950"
        loading="lazy"
      />
    </div>

    <div
      v-else
      class="mx-auto max-w-3xl flex flex-col items-center justify-center rounded-xl border border-dashed border-gray-300 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/50 py-8 px-4 text-gray-400"
    >
      <svg class="w-8 h-8 mb-2 opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
      </svg>
      <p class="text-sm">Choose a file or PDF from the library, or paste a file URL</p>
    </div>
  </div>
</template>
