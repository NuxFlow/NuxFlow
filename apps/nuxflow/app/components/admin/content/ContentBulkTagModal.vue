<script setup lang="ts">
// Adding or removing categories and tags on the selected rows (useContentBulkActions).
defineProps<{
  count: number
  taxonomies: Array<{ id: string; name: string; terms: Array<{ id: string; name: string }> }>
  termIds: Set<string>
  loading: boolean
  applying: boolean
}>()

defineEmits<{
  toggleTerm: [termId: string, on: boolean]
  apply: []
}>()

const open = defineModel<boolean>('open', { required: true })
const mode = defineModel<'add' | 'remove'>('mode', { required: true })
</script>

<template>
  <UModal v-model:open="open" :title="`Tag ${count} selected item${count === 1 ? '' : 's'}`">
    <template #body>
      <div class="space-y-4">
        <div class="flex gap-1 p-1 bg-gray-100 dark:bg-gray-800 rounded-lg w-fit text-xs">
          <button
            type="button"
            class="px-3 py-1.5 rounded-md font-medium transition-colors"
            :class="mode === 'add' ? 'bg-white dark:bg-gray-900 shadow-sm text-gray-900 dark:text-white' : 'text-gray-500'"
            @click="mode = 'add'"
          >
            Add terms
          </button>
          <button
            type="button"
            class="px-3 py-1.5 rounded-md font-medium transition-colors"
            :class="mode === 'remove' ? 'bg-white dark:bg-gray-900 shadow-sm text-gray-900 dark:text-white' : 'text-gray-500'"
            @click="mode = 'remove'"
          >
            Remove terms
          </button>
        </div>

        <div v-if="loading" class="py-4 flex items-center gap-2 text-sm text-gray-400">
          <UIcon name="i-lucide-loader-2" class="w-4 h-4 animate-spin" />
          Loading categories &amp; tags…
        </div>

        <p v-else-if="!taxonomies.length" class="text-sm text-gray-400">
          No categories or tags created yet. Add some under Categories &amp; tags first.
        </p>

        <div v-else class="space-y-4 max-h-72 overflow-y-auto pr-1">
          <div v-for="group in taxonomies" :key="group.id" class="space-y-1.5">
            <p class="text-xs font-semibold uppercase tracking-wide text-gray-400">{{ group.name }}</p>
            <div class="flex flex-wrap gap-2">
              <label
                v-for="term in group.terms"
                :key="term.id"
                class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs cursor-pointer transition-colors"
                :class="termIds.has(term.id)
                  ? 'border-primary-500 bg-primary-50 dark:bg-primary-950/40 text-primary-700 dark:text-primary-300'
                  : 'border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300'"
              >
                <input
                  type="checkbox"
                  class="sr-only"
                  :checked="termIds.has(term.id)"
                  @change="$emit('toggleTerm', term.id, ($event.target as HTMLInputElement).checked)"
                >
                <span>{{ term.name }}</span>
              </label>
            </div>
          </div>
        </div>
      </div>
    </template>
    <template #footer>
      <UButton variant="ghost" @click="open = false">Cancel</UButton>
      <UButton
        :loading="applying"
        :disabled="!termIds.size"
        @click="$emit('apply')"
      >
        {{ mode === 'add' ? 'Apply tags' : 'Remove tags' }}
      </UButton>
    </template>
  </UModal>
</template>
