<script setup lang="ts">
// The rich-text editor's toolbar: the buttons useTipTapToolbar() lists, the code block's
// language while one is selected, and the AI buttons on the right.
import type { Editor } from '@tiptap/vue-3'
import type { ToolGroup } from '~/composables/useTipTapToolbar'

const props = defineProps<{
  editor: Editor
  tools: ToolGroup[]
  grammarOpen: boolean
}>()

defineEmits<{
  generate: []
  toggleGrammar: []
}>()

const CODE_LANGUAGES = [
  { label: 'Plain text', value: '' },
  { label: 'HTML', value: 'html' },
  { label: 'CSS', value: 'css' },
  { label: 'JavaScript', value: 'javascript' },
  { label: 'TypeScript', value: 'typescript' },
  { label: 'Vue', value: 'vue' },
  { label: 'JSX / TSX', value: 'tsx' },
  { label: 'JSON', value: 'json' },
  { label: 'Python', value: 'python' },
  { label: 'PHP', value: 'php' },
  { label: 'SQL', value: 'sql' },
  { label: 'Bash / Shell', value: 'bash' },
  { label: 'YAML', value: 'yaml' },
]

const isCodeBlockActive = computed(() => props.editor.isActive('codeBlock'))

const codeBlockLanguage = computed({
  get() {
    return (props.editor.getAttributes('codeBlock').language as string | undefined) ?? ''
  },
  set(lang: string) {
    props.editor.chain().focus().updateAttributes('codeBlock', { language: lang || null }).run()
  },
})
</script>

<template>
  <div class="flex flex-wrap items-center gap-0.5 px-3 py-2 border-b border-gray-200 dark:border-gray-800 bg-gray-50/80 dark:bg-gray-900/50">
    <template v-for="group in tools" :key="group.group">
      <UButton
        v-for="item in group.items"
        :key="item.label"
        :icon="item.icon"
        :aria-label="item.label"
        :title="item.label"
        size="xs"
        :color="item.active ? 'primary' : 'neutral'"
        :variant="item.active ? 'soft' : 'ghost'"
        :disabled="item.disabled ?? false"
        @click="item.action()"
      />
      <div class="w-px h-4 bg-gray-200 dark:bg-gray-700 mx-1 last:hidden" />
    </template>

    <select
      v-if="isCodeBlockActive"
      v-model="codeBlockLanguage"
      class="ml-1 px-2 py-1 text-xs rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300 focus:outline-none focus:ring-1 focus:ring-primary-500"
      title="Code language"
    >
      <option v-for="lang in CODE_LANGUAGES" :key="lang.value" :value="lang.value">{{ lang.label }}</option>
    </select>

    <!-- AI toolbar -->
    <div class="ml-auto flex items-center gap-1">
      <div class="w-px h-4 bg-gray-200 dark:bg-gray-700 mr-1" />
      <UButton
        icon="i-lucide-sparkles"
        size="xs"
        color="primary"
        variant="ghost"
        aria-label="Generate content with AI"
        title="Generate content with AI"
        @click="$emit('generate')"
      />
      <UButton
        icon="i-lucide-spell-check"
        size="xs"
        :color="grammarOpen ? 'primary' : 'neutral'"
        :variant="grammarOpen ? 'soft' : 'ghost'"
        aria-label="Grammar & spell check"
        title="Grammar & spell check"
        @click="$emit('toggleGrammar')"
      />
    </div>
  </div>
</template>
