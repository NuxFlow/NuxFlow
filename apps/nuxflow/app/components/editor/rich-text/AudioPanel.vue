<script setup lang="ts">
// Inserting an audio player (`audio` node, utils/tiptap-extensions.ts). Mounted fresh each
// time it opens, so it starts empty.
import type { Editor } from '@tiptap/vue-3'

const props = defineProps<{ editor: Editor }>()
const emit = defineEmits<{ close: [] }>()

const src = ref('')
const title = ref('')
const caption = ref('')
const error = ref('')
const libraryOpen = ref(false)

function fromLibrary(file: { url: string; altText?: string; caption?: string }) {
  src.value = file.url
  if (!title.value && file.altText) title.value = file.altText
  if (!caption.value && file.caption) caption.value = file.caption
  libraryOpen.value = false
}

function insert() {
  const value = src.value.trim()
  if (!value || /^(?:javascript|data|vbscript):/i.test(value)) {
    error.value = 'Enter an audio URL or choose an audio file from the Media Library.'
    return
  }
  props.editor.chain().focus().insertContent({
    type: 'audio',
    attrs: {
      src: value,
      title: title.value.trim(),
      caption: caption.value.trim(),
    },
  }).run()
  emit('close')
}
</script>

<template>
  <div class="border-b border-gray-200 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/30 px-4 py-3 space-y-2">
    <div class="flex flex-wrap items-center gap-2">
      <input
        v-model="src"
        type="text"
        placeholder="Audio file URL (.mp3, .wav, .ogg, .m4a)"
        aria-label="Audio URL"
        class="flex-1 min-w-48 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
        @keydown.enter.prevent="insert()"
        @keydown.escape.prevent="$emit('close')"
      >
      <UButton size="xs" variant="outline" icon="i-lucide-folder-open" @click="libraryOpen = true">Library</UButton>
      <input
        v-model="title"
        type="text"
        placeholder="Title (optional)"
        aria-label="Audio title"
        class="w-40 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
        @keydown.enter.prevent="insert()"
        @keydown.escape.prevent="$emit('close')"
      >
      <input
        v-model="caption"
        type="text"
        placeholder="Caption (optional)"
        aria-label="Audio caption"
        class="w-40 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
        @keydown.enter.prevent="insert()"
        @keydown.escape.prevent="$emit('close')"
      >
      <UButton size="xs" variant="ghost" @click="$emit('close')">Cancel</UButton>
      <UButton size="xs" color="primary" @click="insert()">Insert audio</UButton>
    </div>
    <p v-if="error" class="text-xs text-red-500">{{ error }}</p>

    <UModal v-model:open="libraryOpen" title="Select Audio">
      <template #body>
        <EditorMediaPicker kind="audio" @select="fromLibrary" />
      </template>
    </UModal>
  </div>
</template>
