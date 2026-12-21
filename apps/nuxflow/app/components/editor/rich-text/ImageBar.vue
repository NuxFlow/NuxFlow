<script setup lang="ts">
// The selected image's alt text, caption, size and alignment, under the toolbar.
import type { Editor } from '@tiptap/vue-3'
import type { ImageAlign, ImageSize } from '#shared/lib/editor-helpers'

const props = defineProps<{ editor: Editor }>()

const IMAGE_SIZE_OPTIONS: Array<{ label: string; value: ImageSize }> = [
  { label: 'Small', value: 'sm' },
  { label: 'Medium', value: 'md' },
  { label: 'Large', value: 'lg' },
  { label: 'Full', value: 'full' },
]

const IMAGE_ALIGN_OPTIONS: Array<{ icon: string; label: string; value: ImageAlign }> = [
  { icon: 'i-lucide-align-left', label: 'Align image left', value: 'left' },
  { icon: 'i-lucide-align-center', label: 'Align image center', value: 'center' },
  { icon: 'i-lucide-align-right', label: 'Align image right', value: 'right' },
]

/** One attribute of the selected image, read and written through TipTap. */
function imageAttr<T>(name: string, fallback: T, read: (v: unknown) => T = v => (v as T | undefined) ?? fallback) {
  return computed<T>({
    get: () => read(props.editor.getAttributes('image')[name]),
    set: (value: T) => {
      props.editor.commands.updateAttributes('image', { [name]: value })
    },
  })
}

const imageAlt = imageAttr('alt', '', v => String(v ?? ''))
const imageCaption = imageAttr('caption', '', v => String(v ?? ''))
const imageSize = imageAttr<ImageSize>('size', 'full')
const imageAlign = imageAttr<ImageAlign>('align', 'center')

function removeSelectedImage() {
  props.editor.chain().focus().deleteSelection().run()
}
</script>

<template>
  <div
    class="border-b border-gray-200 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-900/40 px-4 py-2.5 flex flex-wrap items-center gap-2"
    aria-label="Image properties"
  >
    <input
      v-model="imageAlt"
      type="text"
      placeholder="Alt text (accessibility & SEO)"
      aria-label="Image alt text"
      class="flex-1 min-w-44 px-2 py-1 text-xs rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
    >
    <input
      v-model="imageCaption"
      type="text"
      placeholder="Caption (optional)"
      aria-label="Image caption"
      class="flex-1 min-w-40 px-2 py-1 text-xs rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
    >
    <div class="flex items-center gap-0.5 border border-gray-200 dark:border-gray-700 rounded p-0.5 bg-white dark:bg-gray-800" role="group" aria-label="Image size">
      <UButton
        v-for="opt in IMAGE_SIZE_OPTIONS"
        :key="opt.value"
        size="xs"
        :color="imageSize === opt.value ? 'primary' : 'neutral'"
        :variant="imageSize === opt.value ? 'soft' : 'ghost'"
        @click="imageSize = opt.value"
      >
        {{ opt.label }}
      </UButton>
    </div>
    <div class="flex items-center gap-0.5 border border-gray-200 dark:border-gray-700 rounded p-0.5 bg-white dark:bg-gray-800" role="group" aria-label="Image alignment">
      <UButton
        v-for="opt in IMAGE_ALIGN_OPTIONS"
        :key="opt.value"
        :icon="opt.icon"
        :aria-label="opt.label"
        :title="opt.label"
        size="xs"
        :color="imageAlign === opt.value ? 'primary' : 'neutral'"
        :variant="imageAlign === opt.value ? 'soft' : 'ghost'"
        @click="imageAlign = opt.value"
      />
    </div>
    <UButton
      icon="i-lucide-trash-2"
      size="xs"
      color="error"
      variant="ghost"
      aria-label="Remove image"
      title="Remove image"
      @click="removeSelectedImage"
    />
  </div>
</template>
