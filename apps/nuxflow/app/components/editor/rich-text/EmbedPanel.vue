<script setup lang="ts">
// Inserting an embed (Spotify, SoundCloud, Figma, Loom…) as an `embed` node. Mounted fresh
// each time it opens, so it starts empty.
import type { Editor } from '@tiptap/vue-3'
import { clampEmbedHeight, isSafeEmbedUrl } from '#shared/lib/editor-helpers'

const props = defineProps<{ editor: Editor }>()
const emit = defineEmits<{ close: [] }>()

const url = ref('')
const title = ref('')
const height = ref(400)
const error = ref('')

function insert() {
  const value = url.value.trim()
  if (!isSafeEmbedUrl(value)) {
    error.value = 'Enter a valid public https:// embed URL (for example Spotify, SoundCloud, Figma, or Loom).'
    return
  }
  props.editor.chain().focus().insertContent({
    type: 'embed',
    attrs: {
      url: value,
      title: title.value.trim(),
      height: clampEmbedHeight(height.value),
    },
  }).run()
  emit('close')
}
</script>

<template>
  <div class="border-b border-gray-200 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/30 px-4 py-3 space-y-2">
    <div class="flex flex-wrap items-center gap-2">
      <input
        v-model="url"
        type="url"
        placeholder="https:// embed URL (Spotify, SoundCloud, Figma, Loom…)"
        aria-label="Embed URL"
        class="flex-1 min-w-52 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
        @keydown.enter.prevent="insert()"
        @keydown.escape.prevent="$emit('close')"
      >
      <input
        v-model="title"
        type="text"
        placeholder="Title / caption (optional)"
        aria-label="Embed title"
        class="w-44 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
        @keydown.enter.prevent="insert()"
        @keydown.escape.prevent="$emit('close')"
      >
      <input
        v-model.number="height"
        type="number"
        min="120"
        max="1200"
        step="20"
        aria-label="Embed height in pixels"
        title="Height (px)"
        class="w-20 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
      >
      <UButton size="xs" variant="ghost" @click="$emit('close')">Cancel</UButton>
      <UButton size="xs" color="primary" @click="insert()">Insert embed</UButton>
    </div>
    <p v-if="error" class="text-xs text-red-500">{{ error }}</p>
  </div>
</template>
