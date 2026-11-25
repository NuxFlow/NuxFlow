<script setup lang="ts">
import { computed, ref } from 'vue'
import UIcon from '@nuxt/ui/components/Icon.vue'

const props = defineProps<{
  modelValue: unknown
  label: string
  placeholder?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const COMMON_ICONS = [
  'i-lucide-zap', 'i-lucide-shield-check', 'i-lucide-sparkles', 'i-lucide-globe',
  'i-lucide-star', 'i-lucide-heart', 'i-lucide-check', 'i-lucide-check-circle',
  'i-lucide-clock', 'i-lucide-map-pin', 'i-lucide-mail', 'i-lucide-phone',
  'i-lucide-calendar', 'i-lucide-users', 'i-lucide-user', 'i-lucide-camera',
  'i-lucide-image', 'i-lucide-video', 'i-lucide-music', 'i-lucide-book-open',
  'i-lucide-award', 'i-lucide-rocket', 'i-lucide-lock', 'i-lucide-key',
  'i-lucide-sun', 'i-lucide-moon', 'i-lucide-coffee', 'i-lucide-utensils',
  'i-lucide-shopping-bag', 'i-lucide-credit-card', 'i-lucide-truck', 'i-lucide-gift',
  'i-lucide-headphones', 'i-lucide-message-circle', 'i-lucide-bell', 'i-lucide-megaphone',
  'i-lucide-leaf', 'i-lucide-flame', 'i-lucide-compass', 'i-lucide-layers',
  'i-lucide-code', 'i-lucide-palette', 'i-lucide-briefcase', 'i-lucide-home',
  'i-lucide-building', 'i-lucide-dumbbell', 'i-lucide-graduation-cap', 'i-lucide-wrench',
  'i-lucide-settings', 'i-lucide-search', 'i-lucide-trending-up', 'i-lucide-bar-chart-2',
  'i-lucide-file-text', 'i-lucide-folder', 'i-lucide-download', 'i-lucide-share-2',
] as const

const open = ref(false)
const query = ref('')
const current = computed(() => String(props.modelValue ?? '').trim())

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return COMMON_ICONS
  return COMMON_ICONS.filter(name => name.toLowerCase().includes(q))
})

function pick(name: string) {
  emit('update:modelValue', name)
  open.value = false
  query.value = ''
}
</script>

<template>
  <div class="space-y-1.5">
    <div class="flex items-center gap-1.5">
      <button
        type="button"
        class="h-8 w-8 shrink-0 flex items-center justify-center rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-200 hover:border-primary-400 transition-colors"
        :aria-label="`Pick an icon for ${label}`"
        :title="open ? 'Close icon picker' : 'Choose an icon'"
        @click="open = !open"
      >
        <UIcon v-if="current" :name="current" mode="svg" class="w-4 h-4" />
        <UIcon v-else name="i-lucide-smile" mode="svg" class="w-4 h-4 opacity-40" />
      </button>
      <input
        type="text"
        :value="current"
        :placeholder="placeholder || 'i-lucide-star'"
        :aria-label="label"
        class="flex-1 min-w-0 px-2.5 py-1.5 text-sm rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 font-mono focus:outline-none focus:ring-2 focus:ring-primary-500"
        @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)"
      >
      <button
        v-if="current"
        type="button"
        class="text-xs text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 px-1 shrink-0"
        title="Clear icon"
        aria-label="Clear icon"
        @click="emit('update:modelValue', '')"
      >
        ×
      </button>
    </div>

    <div
      v-if="open"
      class="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 p-2 space-y-2 shadow-sm"
    >
      <input
        v-model="query"
        type="search"
        placeholder="Filter icons…"
        aria-label="Filter icons"
        class="w-full px-2 py-1 text-xs rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-950 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
      >
      <div class="grid grid-cols-7 gap-1 max-h-36 overflow-y-auto">
        <button
          v-for="name in filtered"
          :key="name"
          type="button"
          :title="name.replace('i-lucide-', '')"
          :aria-label="name"
          class="flex items-center justify-center h-7 rounded border transition-colors"
          :class="current === name
            ? 'border-primary-500 bg-primary-50 dark:bg-primary-950 text-primary-600 dark:text-primary-400'
            : 'border-transparent hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-600 dark:text-gray-300'"
          @click="pick(name)"
        >
          <UIcon :name="name" mode="svg" class="w-4 h-4" />
        </button>
      </div>
      <p v-if="!filtered.length" class="text-xs text-gray-400 text-center py-1">No matching icons</p>
    </div>
  </div>
</template>
