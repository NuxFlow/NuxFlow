<script setup lang="ts">
// Find and replace (useFindReplace), opened with Ctrl/Cmd+F or the toolbar.
const props = defineProps<{
  matchCount: number
  /** Which match is selected, from 0. */
  current: number
  /** Hands the find box to useFindReplace, which focuses it. */
  inputRef: (el: Element | ComponentPublicInstance | null) => void
}>()

defineEmits<{
  step: [direction: 1 | -1]
  replace: []
  replaceAll: []
  close: []
}>()

const query = defineModel<string>('query', { required: true })
const replacement = defineModel<string>('replacement', { required: true })
const matchCase = defineModel<boolean>('matchCase', { required: true })

const summary = computed(() => {
  if (!query.value) return ''
  return props.matchCount ? `${props.current + 1} of ${props.matchCount}` : 'No matches'
})
</script>

<template>
  <div
    class="border-b border-gray-200 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/30 px-4 py-2.5 flex flex-wrap items-center gap-2"
    role="search"
    aria-label="Find and replace"
  >
    <input
      :ref="inputRef"
      v-model="query"
      type="text"
      placeholder="Find"
      aria-label="Find"
      class="w-44 px-2 py-1 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
      @keydown.enter.prevent="$emit('step', $event.shiftKey ? -1 : 1)"
      @keydown.escape.prevent="$emit('close')"
    >
    <span class="text-xs text-gray-500 min-w-16" data-testid="find-count" aria-live="polite">{{ summary }}</span>
    <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-chevron-up" aria-label="Previous match" :disabled="!matchCount" @click="$emit('step', -1)" />
    <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-chevron-down" aria-label="Next match" :disabled="!matchCount" @click="$emit('step', 1)" />
    <label class="flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300">
      <input v-model="matchCase" type="checkbox" class="rounded">
      Match case
    </label>
    <input
      v-model="replacement"
      type="text"
      placeholder="Replace with"
      aria-label="Replace with"
      class="w-44 px-2 py-1 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
      @keydown.enter.prevent="$emit('replace')"
      @keydown.escape.prevent="$emit('close')"
    >
    <UButton size="xs" variant="outline" :disabled="!matchCount" @click="$emit('replace')">Replace</UButton>
    <UButton size="xs" variant="outline" :disabled="!matchCount" @click="$emit('replaceAll')">Replace all</UButton>
    <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-x" aria-label="Close find" class="ml-auto" @click="$emit('close')" />
  </div>
</template>
