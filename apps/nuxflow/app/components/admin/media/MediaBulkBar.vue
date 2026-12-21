<script setup lang="ts">
// The bar for selected files: move them to a folder or delete them (useMediaSelection).
// Floats over the page instead of pushing the files down (QA GAP-012).
defineProps<{
  count: number
  folderOptions: { label: string; value: string | null }[]
  busy: boolean
}>()

defineEmits<{
  move: []
  delete: []
  clear: []
}>()

const folder = defineModel<string | null>('folder', { required: true })
</script>

<template>
  <div class="fixed bottom-4 inset-x-4 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 z-40 flex flex-wrap items-center gap-2 rounded-lg border border-primary-200 dark:border-primary-900 bg-white dark:bg-gray-900 shadow-lg px-3 py-2" data-testid="media-bulk-bar">
    <span class="text-sm font-medium text-gray-900 dark:text-white">{{ count }} selected</span>
    <USelect v-model="folder" :items="folderOptions" size="xs" class="w-40" aria-label="Move to folder" />
    <UButton size="xs" variant="soft" icon="i-lucide-folder-input" :loading="busy" @click="$emit('move')">Move</UButton>
    <UButton size="xs" variant="soft" color="error" icon="i-lucide-trash-2" :loading="busy" @click="$emit('delete')">Delete</UButton>
    <UButton size="xs" variant="ghost" color="neutral" class="ml-auto" @click="$emit('clear')">Clear</UButton>
  </div>
</template>
