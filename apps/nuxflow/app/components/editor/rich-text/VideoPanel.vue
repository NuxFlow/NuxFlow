<script setup lang="ts">
// Inserting a video: a YouTube, Vimeo, Cloudflare Stream or self-hosted link, as a `video`
// node (utils/tiptap-video.ts). Mounted fresh each time it opens, so it starts empty.
import type { Editor } from '@tiptap/vue-3'
import { parseDirectVideoUrl, parseVideoUrl } from '@nuxflow/canvas/video'

const props = defineProps<{ editor: Editor }>()
const emit = defineEmits<{ close: [] }>()

const url = ref('')
const caption = ref('')
const error = ref('')
const libraryOpen = ref(false)

function fromLibrary(file: { url: string; caption?: string }) {
  url.value = file.url
  if (!caption.value && file.caption) caption.value = file.caption
  libraryOpen.value = false
}

function insert() {
  const value = url.value.trim()
  if (!parseVideoUrl(value) && !parseDirectVideoUrl(value)) {
    error.value = 'Paste a YouTube, Vimeo, Cloudflare Stream, or direct video (.mp4/.webm) link.'
    return
  }
  // Shorts are vertical.
  const aspectRatio = /youtube\.com\/shorts\//i.test(value) ? '9:16' : '16:9'
  props.editor.chain().focus().insertContent({ type: 'video', attrs: { url: value, caption: caption.value.trim(), aspectRatio } }).run()
  emit('close')
}
</script>

<template>
  <div class="border-b border-gray-200 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/30 px-4 py-3 space-y-2">
    <div class="flex flex-wrap items-center gap-2">
      <input
        v-model="url"
        type="text"
        placeholder="YouTube, Vimeo, Cloudflare Stream, or .mp4/.webm link"
        aria-label="Video link"
        class="flex-1 min-w-48 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
        @keydown.enter.prevent="insert()"
        @keydown.escape.prevent="$emit('close')"
      >
      <UButton size="xs" variant="outline" icon="i-lucide-folder-open" @click="libraryOpen = true">Library</UButton>
      <input
        v-model="caption"
        type="text"
        placeholder="Caption (optional)"
        aria-label="Video caption"
        class="flex-1 min-w-40 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
        @keydown.enter.prevent="insert()"
        @keydown.escape.prevent="$emit('close')"
      >
      <UButton size="xs" variant="ghost" @click="$emit('close')">Cancel</UButton>
      <UButton size="xs" color="primary" @click="insert()">Insert video</UButton>
    </div>
    <p v-if="error" class="text-xs text-red-500">{{ error }}</p>

    <UModal v-model:open="libraryOpen" title="Select Video">
      <template #body>
        <EditorMediaPicker kind="video" @select="fromLibrary" />
      </template>
    </UModal>
  </div>
</template>
