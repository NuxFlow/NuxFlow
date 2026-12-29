<script setup lang="ts">
// The link box under the toolbar (useLinkPanel). Typing words lists matching pages and posts.
import type { LinkSuggestion } from '~/composables/useLinkPanel'

defineProps<{
  error: string
  suggestions: LinkSuggestion[]
  /** Hands the address box to useLinkPanel, which focuses it. */
  inputRef: (el: Element | ComponentPublicInstance | null) => void
}>()

defineEmits<{
  confirm: []
  cancel: []
  pick: [suggestion: LinkSuggestion]
}>()

const url = defineModel<string>('url', { required: true })
const newTab = defineModel<boolean>('newTab', { required: true })
const nofollow = defineModel<boolean>('nofollow', { required: true })
const sponsored = defineModel<boolean>('sponsored', { required: true })
const button = defineModel<boolean>('button', { required: true })
</script>

<template>
  <!-- Sticky so it stays beside the text when a link far down a long post is edited; the
       negative offsets cancel the admin <main>'s padding, as in the Canvas toolbar. -->
  <div class="sticky -top-4 md:-top-6 z-20 border-b border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-900 px-4 py-3">
    <div class="flex items-center gap-2">
      <input
        :ref="inputRef"
        v-model="url"
        type="text"
        placeholder="A page's name, /about, #section or a web address"
        aria-label="Link to"
        class="flex-1 min-w-0 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
        @keydown.enter.prevent="$emit('confirm')"
        @keydown.escape.prevent="$emit('cancel')"
      >
      <label class="flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300 shrink-0">
        <input v-model="newTab" type="checkbox" class="rounded">
        New tab
      </label>
      <UButton size="xs" variant="ghost" @click="$emit('cancel')">Cancel</UButton>
      <UButton size="xs" color="primary" @click="$emit('confirm')">{{ url.trim() ? 'Apply' : 'Remove link' }}</UButton>
    </div>
    <div class="flex flex-wrap items-center gap-x-4 gap-y-1 mt-2 text-xs text-gray-600 dark:text-gray-300">
      <label class="flex items-center gap-1.5" title="Tells search engines you don't vouch for the page you link to">
        <input v-model="nofollow" type="checkbox" class="rounded" data-testid="link-nofollow">
        No-follow
      </label>
      <label class="flex items-center gap-1.5" title="For paid, sponsored and affiliate links (Google asks for this)">
        <input v-model="sponsored" type="checkbox" class="rounded" data-testid="link-sponsored">
        Sponsored or affiliate
      </label>
      <label class="flex items-center gap-1.5">
        <input v-model="button" type="checkbox" class="rounded" data-testid="link-button">
        Show as a button
      </label>
    </div>
    <p v-if="error" class="text-xs text-red-500 mt-1.5">{{ error }}</p>
    <ul v-if="suggestions.length" class="mt-2 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 divide-y divide-gray-100 dark:divide-gray-700" aria-label="Pages and posts">
      <li v-for="s in suggestions" :key="s.id">
        <button type="button" class="w-full text-left px-2 py-1.5 text-sm hover:bg-gray-50 dark:hover:bg-gray-700 flex items-center justify-between gap-2" @click="$emit('pick', s)">
          <span class="truncate">{{ s.title }}</span>
          <span class="text-xs text-gray-400 shrink-0">{{ s.type }} · {{ s.path }}</span>
        </button>
      </li>
    </ul>
  </div>
</template>
