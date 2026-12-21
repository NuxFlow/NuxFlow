<script setup lang="ts">
// The bar over an AI draft or suggestion under review (useCanvasAiReview): keep, try again
// or discard, and the list of what changed.
import type { AiPageChange } from '../types'
import type { AiReview } from './useCanvasAiReview'

defineProps<{ review: AiReview }>()

defineEmits<{
  discard: []
  retry: []
  keep: []
  /** A change in the list was clicked: show its block. */
  showChange: [change: AiPageChange]
}>()

const showChanges = defineModel<boolean>('showChanges', { required: true })

const CHANGE_ICON: Record<AiPageChange['kind'], string> = { updated: '✎', added: '+', removed: '−', moved: '↕' }
const CHANGE_VERB: Record<AiPageChange['kind'], string> = { updated: 'Changed', added: 'Added', removed: 'Removed', moved: 'Moved' }
</script>

<template>
  <div
    role="status"
    class="flex flex-wrap items-center gap-3 px-4 py-2.5 border-b border-primary-200 dark:border-primary-900 bg-primary-50 dark:bg-primary-950/40 text-sm"
  >
    <span class="flex items-center gap-2 text-primary-800 dark:text-primary-200 flex-1 min-w-[12rem]">
      <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" />
      </svg>
      <span v-if="review.edit" class="min-w-0">
        <span class="font-medium">AI suggestion — nothing is saved until you keep it.</span>
        <span v-if="review.edit.summary" class="block text-xs text-primary-700/90 dark:text-primary-300/90">{{ review.edit.summary }}</span>
      </span>
      <span v-else>AI draft — review it on the canvas, then keep or discard it. Nothing is saved until you keep it.</span>
    </span>
    <div class="flex items-center gap-2">
      <button type="button" class="px-3 py-1.5 rounded-lg text-xs font-medium text-gray-700 dark:text-gray-200 border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 hover:border-red-400 hover:text-red-600 transition-colors" @click="$emit('discard')">
        Discard
      </button>
      <button type="button" class="px-3 py-1.5 rounded-lg text-xs font-medium text-gray-700 dark:text-gray-200 border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 hover:border-primary-400 hover:text-primary-600 transition-colors" @click="$emit('retry')">
        {{ review.edit ? 'Try again' : 'Regenerate' }}
      </button>
      <button type="button" data-testid="ai-keep" class="px-3 py-1.5 rounded-lg text-xs font-medium text-white bg-primary-600 hover:bg-primary-700 transition-colors" @click="$emit('keep')">
        Keep
      </button>
    </div>
    <div v-if="review.edit" class="basis-full">
      <button type="button" class="text-xs font-medium text-primary-700 dark:text-primary-300 hover:underline" :aria-expanded="showChanges" @click="showChanges = !showChanges">
        {{ showChanges ? 'Hide' : 'Show' }} what changed ({{ review.edit.changes.length }})
      </button>
      <ul v-if="showChanges" class="mt-1.5 space-y-1" data-testid="ai-change-list">
        <li v-for="(c, i) in review.edit.changes" :key="i">
          <button
            type="button"
            class="flex items-start gap-2 text-left text-xs text-gray-700 dark:text-gray-200 hover:text-primary-700 dark:hover:text-primary-300 disabled:hover:text-gray-700 disabled:cursor-default"
            :disabled="c.kind === 'removed'"
            @click="$emit('showChange', c)"
          >
            <span class="w-4 shrink-0 text-center font-semibold text-primary-600" aria-hidden="true">{{ CHANGE_ICON[c.kind] }}</span>
            <span>
              <span class="font-medium">{{ CHANGE_VERB[c.kind] }} {{ c.blockName }}</span><span v-if="c.fields?.length" class="text-gray-500 dark:text-gray-400"> ({{ c.fields.join(', ') }})</span><span v-if="c.note"> — {{ c.note }}</span>
            </span>
          </button>
        </li>
      </ul>
      <p v-if="showChanges && review.edit.skipped" class="mt-1 text-xs text-gray-500 dark:text-gray-400">
        {{ review.edit.skipped }} suggested {{ review.edit.skipped === 1 ? 'change was' : 'changes were' }} left out because {{ review.edit.skipped === 1 ? 'it' : 'they' }} didn't fit the page's blocks.
      </p>
    </div>
  </div>
</template>
