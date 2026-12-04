<script setup lang="ts">
import type { Editor } from '@tiptap/vue-3'
import { generateJSON, type JSONContent } from '@tiptap/core'
import { renderTipTap } from '#shared/lib/render-tiptap'

const props = defineProps<{ editor: Editor | undefined }>()
const emit = defineEmits<{
  'update:modelValue': [value: unknown]
  close: []
}>()

const generateDescription = ref('')
const generateTone = ref<'professional' | 'casual' | 'friendly' | 'technical'>('professional')
const generateFormat = ref<'prose' | 'listicle' | 'howto' | 'faq'>('prose')
const generating = ref(false)
const generateError = ref('')

const toneOptions = [
  { label: 'Professional', value: 'professional' },
  { label: 'Casual', value: 'casual' },
  { label: 'Friendly', value: 'friendly' },
  { label: 'Technical', value: 'technical' },
]

const formatOptions = [
  { label: 'Prose', value: 'prose' },
  { label: 'Listicle', value: 'listicle' },
  { label: 'How-to guide', value: 'howto' },
  { label: 'FAQ', value: 'faq' },
]

// Capped like typing is (the textarea's maxlength) — a long dictation used to push the
// description past the server's 500-character limit and fail with a validation error.
function appendDictation(text: string) {
  generateDescription.value = (generateDescription.value ? `${generateDescription.value.trimEnd()} ${text}` : text).slice(0, 500)
}

const noteEditorAiChange = useNoteEditorAiChange()

// AI suggests, the person approves: the draft is shown here first, and only Insert puts it
// in the post. It used to go straight in, and on a published post autosave made it live
// 10 seconds later, before anyone had read it.
interface Draft { doc: JSONContent; previewHtml: string }
const draft = ref<Draft | null>(null)

async function generateContent() {
  if (generateDescription.value.length < 5 || !props.editor) return
  generating.value = true
  generateError.value = ''
  try {
    const { html } = await $fetch<{ html: string }>('/api/v1/ai/generate-content', {
      method: 'POST',
      body: { description: generateDescription.value, tone: generateTone.value, format: generateFormat.value },
    })
    // Read through the editor's own schema (anything it can't hold is dropped), and shown
    // with the site's renderer, which only writes safe markup — never the AI's HTML itself.
    const doc: JSONContent = generateJSON(html, props.editor.extensionManager.extensions)
    if (!doc.content?.length) throw new Error('The AI came back with no text. Try again, or describe it differently.')
    draft.value = { doc, previewHtml: renderTipTap(doc) }
  } catch (e: unknown) {
    generateError.value = getErrorMessage(e, 'Generation failed. Check your AI provider settings.')
  } finally {
    generating.value = false
  }
}

function insertDraft() {
  const editor = props.editor
  if (!draft.value || !editor) return
  // An empty post gets the draft as its body; one that already has writing gets it at the
  // cursor — replacing everything the author had written would lose their work.
  if (editor.isEmpty) editor.commands.setContent(draft.value.doc)
  else editor.commands.insertContent(draft.value.doc.content ?? [])
  emit('update:modelValue', editor.getJSON())
  noteEditorAiChange({ kind: 'generate', summary: `Text drafted with AI: ${generateDescription.value}`.slice(0, 300) })
  generateDescription.value = ''
  draft.value = null
  emit('close')
}
</script>

<template>
  <!-- Step 2: the draft, to read before anything goes into the post. -->
  <div v-if="draft" class="space-y-4" data-testid="ai-text-draft">
    <p class="text-sm text-gray-600 dark:text-gray-300">
      Read it through first — nothing is added to your post until you press <strong>Insert</strong>.
      {{ editor && !editor.isEmpty ? 'It goes where your cursor is.' : '' }}
    </p>
    <!-- eslint-disable-next-line vue/no-v-html -- renderTipTap() output: escaped text, allow-listed tags and URLs only -->
    <div class="nux-editor-prose max-h-96 overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-800 px-4 py-3" v-html="draft.previewHtml" />
    <p class="text-xs text-gray-500">AI can make mistakes — check facts, names and figures.</p>
    <p v-if="generateError" class="text-sm text-red-500">{{ generateError }}</p>
    <div class="flex flex-wrap justify-end gap-2 pt-2">
      <UButton variant="ghost" @click="draft = null">Change the description</UButton>
      <UButton variant="outline" icon="i-lucide-refresh-cw" :loading="generating" @click="generateContent">Try again</UButton>
      <UButton icon="i-lucide-check" data-testid="ai-text-insert" @click="insertDraft">Insert</UButton>
    </div>
  </div>

  <div v-else class="space-y-4">
    <UFormField label="Describe what you want to write">
      <template #hint>
        <AiVoiceInput @transcribed="appendDictation" />
      </template>
      <UTextarea
        v-model="generateDescription"
        class="w-full"
        :rows="5"
        autoresize
        :maxrows="12"
        :maxlength="500"
        placeholder="e.g. An introduction to Cloudflare Workers explaining what they are and why developers should use them."
      />
    </UFormField>
    <div class="grid grid-cols-2 gap-3">
      <UFormField label="Tone">
        <USelect v-model="generateTone" :items="toneOptions" />
      </UFormField>
      <UFormField label="Format">
        <USelect v-model="generateFormat" :items="formatOptions" />
      </UFormField>
    </div>
    <p class="text-xs text-gray-500">
      You'll see the text before anything is added{{ editor && !editor.isEmpty ? ' — it goes where your cursor is' : '' }}.
    </p>
    <p v-if="generateError" class="text-sm text-red-500">{{ generateError }}</p>

    <div class="flex justify-end gap-2 pt-2">
      <UButton variant="ghost" @click="emit('close')">Cancel</UButton>
      <UButton
        icon="i-lucide-sparkles"
        :loading="generating"
        :disabled="generateDescription.length < 5"
        @click="generateContent"
      >
        Generate
      </UButton>
    </div>
  </div>
</template>
