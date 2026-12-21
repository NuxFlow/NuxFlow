<script setup lang="ts">
// The content editor's Text (TipTap) / Canvas switch; the switching itself is useEditorMode().
defineProps<{
  mode: 'tiptap' | 'canvas'
  disabled?: boolean
}>()

defineEmits<{
  tiptap: []
  canvas: []
}>()
</script>

<template>
  <div class="flex items-center rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden text-xs">
    <button
      class="px-3 py-1.5 flex items-center gap-1.5 transition-colors"
      :class="mode === 'tiptap'
        ? 'bg-primary-600 text-white'
        : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800'"
      title="TipTap rich-text editor"
      :disabled="disabled"
      @click="$emit('tiptap')"
    >
      <UIcon name="i-lucide-type" class="w-3.5 h-3.5" />
      Text
    </button>
    <button
      class="px-3 py-1.5 flex items-center gap-1.5 transition-colors"
      :class="mode === 'canvas'
        ? 'bg-primary-600 text-white'
        : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800'"
      title="Canvas visual block editor"
      :disabled="disabled"
      @click="$emit('canvas')"
    >
      <UIcon name="i-lucide-layout-panel-top" class="w-3.5 h-3.5" />
      Canvas
    </button>
  </div>
</template>
