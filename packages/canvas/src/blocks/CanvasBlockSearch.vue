<script setup lang="ts">
import { computed, ref } from 'vue'
import type { SpacingValue } from '../types'
import { spacingToCss } from '../utils/spacing'

const props = withDefaults(defineProps<{
  heading?: string
  description?: string
  placeholder?: string
  buttonLabel?: string
  align?: 'left' | 'center'
  bgColor?: string
  textColor?: string
  padding?: SpacingValue
}>(), {
  heading: 'Search this site',
  description: '',
  placeholder: 'Search pages and posts…',
  buttonLabel: 'Search',
  align: 'center',
  bgColor: undefined,
  textColor: undefined,
  padding: undefined,
})

const query = ref('')

const containerStyle = computed(() => ({
  backgroundColor: props.bgColor || 'transparent',
  color: props.textColor || 'inherit',
  padding: spacingToCss(props.padding, '48px 24px'),
}))
</script>

<template>
  <section class="canvas-search w-full" :style="containerStyle">
    <div class="mx-auto max-w-2xl" :class="align === 'center' ? 'text-center' : 'text-left'">
      <h2 v-if="heading" class="text-2xl font-bold tracking-tight text-gray-900 dark:text-white mb-2">
        {{ heading }}
      </h2>
      <p v-if="description" class="text-sm text-gray-500 dark:text-gray-400 mb-5">
        {{ description }}
      </p>
      <form
        action="/search"
        method="get"
        role="search"
        class="flex flex-col sm:flex-row gap-2"
        :class="align === 'center' ? 'justify-center' : 'justify-start'"
      >
        <input
          v-model="query"
          type="search"
          name="q"
          :placeholder="placeholder"
          :aria-label="placeholder || 'Search'"
          class="flex-1 min-w-0 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-4 py-2.5 text-sm text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-primary-500"
        >
        <button
          type="submit"
          class="inline-flex items-center justify-center gap-1.5 rounded-xl bg-primary-500 hover:bg-primary-600 px-5 py-2.5 text-sm font-semibold text-[color:var(--nuxflow-on-primary,#0f172a)] transition-colors cursor-pointer shrink-0"
        >
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-4.35-4.35m0 0A7.5 7.5 0 104.5 4.5a7.5 7.5 0 0012.15 12.15z" />
          </svg>
          {{ buttonLabel || 'Search' }}
        </button>
      </form>
    </div>
  </section>
</template>
