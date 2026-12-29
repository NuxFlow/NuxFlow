<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch, nextTick } from 'vue'
import { useEditor, EditorContent } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import { useAiImprove, AI_IMPROVE_ACTIONS } from './useAiImprove'
import { EmailLinks } from './email-links'
import { linkUrlProblem } from '../utils/links'

const props = defineProps<{ modelValue: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const editor = useEditor({
  extensions: [
    // StarterKit v3 bundles Link (and Underline) — configured here, not added again.
    // TipTap's default puts target="_blank" on every link; here it's the author's choice.
    StarterKit.configure({ link: { openOnClick: false, autolink: true, defaultProtocol: 'https', HTMLAttributes: { target: null, rel: null } } }),
    EmailLinks,
  ],
  content: props.modelValue ?? '',
  editorProps: { attributes: { class: 'nuxflow-richtext-input-prose' } },
  onUpdate({ editor: e }) {
    emit('update:modelValue', e.getHTML())
  },
})

watch(() => props.modelValue, (val) => {
  if (!editor.value) return
  if (editor.value.getHTML() !== (val ?? '')) {
    editor.value.commands.setContent(val ?? '', { emitUpdate: false })
  }
})

onBeforeUnmount(() => {
  editor.value?.destroy()
})

const boldActive = computed(() => editor.value?.isActive('bold') ?? false)
const italicActive = computed(() => editor.value?.isActive('italic') ?? false)
const h2Active = computed(() => editor.value?.isActive('heading', { level: 2 }) ?? false)
const h3Active = computed(() => editor.value?.isActive('heading', { level: 3 }) ?? false)
const blockquoteActive = computed(() => editor.value?.isActive('blockquote') ?? false)
const bulletListActive = computed(() => editor.value?.isActive('bulletList') ?? false)
const orderedListActive = computed(() => editor.value?.isActive('orderedList') ?? false)
const linkActive = computed(() => editor.value?.isActive('link') ?? false)
const linkHref = computed(() => linkActive.value ? String(editor.value?.getAttributes('link').href ?? '') : '')
const linkLabel = computed(() => linkActive.value ? 'Edit link' : 'Insert link')

// Replaces window.prompt() (blocking, no validation, doesn't match the rest of this
// toolbar's chrome) with an inline popover — same interaction pattern as the AI menu below.
const showLinkInput = ref(false)
const linkUrlDraft = ref('')
const linkUrlError = ref('')
const linkUrlInputRef = ref<HTMLInputElement | null>(null)
const linkNewTab = ref(false)

function addLink() {
  const attrs = editor.value?.getAttributes('link') ?? {}
  linkUrlDraft.value = (attrs.href as string | undefined) || ''
  linkNewTab.value = attrs.target === '_blank'
  linkUrlError.value = ''
  showLinkInput.value = true
  nextTick(() => linkUrlInputRef.value?.select())
}

function confirmLink() {
  const url = linkUrlDraft.value.trim()
  if (!url) {
    editor.value?.chain().focus().extendMarkRange('link').unsetLink().run()
    showLinkInput.value = false
    return
  }
  // A site path, #section, web address, mailto: or tel: (utils/links.ts); anything else is
  // rejected here rather than silently stored.
  const problem = linkUrlProblem(url)
  if (problem) {
    linkUrlError.value = problem
    return
  }
  editor.value?.chain().focus().extendMarkRange('link')
    .setLink({ href: url, target: linkNewTab.value ? '_blank' : null, rel: linkNewTab.value ? 'noopener noreferrer' : null })
    .run()
  showLinkInput.value = false
}

function cancelLink() {
  showLinkInput.value = false
  editor.value?.chain().focus().run()
}

// ── AI text improvement ───────────────────────────────────────────────────────

const { aiLoading, aiAlternatives, aiError, showAiMenu, triggerAi: runAiImprove, noteApplied, dismissAlternatives } = useAiImprove()
const aiActions = AI_IMPROVE_ACTIONS

// With a selection only that part is reworded and replaced, so the rest of the
// text keeps its bold, links and lists. Without one the whole text is reworded and
// comes back as plain paragraphs. The model's words always go in as text nodes,
// never parsed as HTML.
const aiRange = ref<{ from: number, to: number } | null>(null)

function triggerAi(instruction: typeof aiActions[number]['value']) {
  const e = editor.value
  if (!e) return
  const { from, to, empty } = e.state.selection
  if (!empty) {
    aiRange.value = { from, to }
    runAiImprove(instruction, e.state.doc.textBetween(from, to, '\n\n'))
  } else {
    aiRange.value = null
    runAiImprove(instruction, e.getText({ blockSeparator: '\n\n' }))
  }
}

function textParagraphs(text: string) {
  return text.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean)
    .map(p => ({ type: 'paragraph', content: [{ type: 'text', text: p }] }))
}

function applyAiAlternative(alt: string) {
  const e = editor.value
  if (!e) return
  const range = aiRange.value
  if (range && range.to <= e.state.doc.content.size) {
    const text = alt.replace(/\s*\n\s*/g, ' ').trim()
    if (text) e.chain().focus().insertContentAt(range, { type: 'text', text }).run()
  } else {
    const paragraphs = textParagraphs(alt)
    if (paragraphs.length) e.commands.setContent({ type: 'doc', content: paragraphs })
  }
  aiRange.value = null
  emit('update:modelValue', e.getHTML())
  noteApplied()
  dismissAlternatives()
}
</script>

<template>
  <div class="border border-gray-200 dark:border-gray-700 rounded-md overflow-visible focus-within:ring-2 focus-within:ring-primary-500">
    <!-- Formatting toolbar -->
    <div class="flex items-center gap-0.5 px-2 py-1 bg-gray-50 dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700">
      <button
        type="button"
        aria-label="Bold"
        title="Bold"
        class="w-6 h-6 flex items-center justify-center rounded text-xs font-bold transition-colors"
        :class="boldActive ? 'bg-primary-100 text-primary-700 dark:bg-primary-900 dark:text-primary-300' : 'text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-700'"
        @mousedown.prevent="editor?.chain().focus().toggleBold().run()"
      >B</button>

      <button
        type="button"
        aria-label="Italic"
        title="Italic"
        class="w-6 h-6 flex items-center justify-center rounded text-xs italic transition-colors"
        :class="italicActive ? 'bg-primary-100 text-primary-700 dark:bg-primary-900 dark:text-primary-300' : 'text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-700'"
        @mousedown.prevent="editor?.chain().focus().toggleItalic().run()"
      >I</button>

      <div class="w-px h-3.5 bg-gray-300 dark:bg-gray-600 mx-0.5" />

      <button
        type="button"
        aria-label="Heading 2"
        title="Heading 2"
        class="w-6 h-6 flex items-center justify-center rounded text-[11px] font-bold transition-colors"
        :class="h2Active ? 'bg-primary-100 text-primary-700 dark:bg-primary-900 dark:text-primary-300' : 'text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-700'"
        @mousedown.prevent="editor?.chain().focus().toggleHeading({ level: 2 }).run()"
      >H2</button>

      <button
        type="button"
        aria-label="Heading 3"
        title="Heading 3"
        class="w-6 h-6 flex items-center justify-center rounded text-[11px] font-bold transition-colors"
        :class="h3Active ? 'bg-primary-100 text-primary-700 dark:bg-primary-900 dark:text-primary-300' : 'text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-700'"
        @mousedown.prevent="editor?.chain().focus().toggleHeading({ level: 3 }).run()"
      >H3</button>

      <button
        type="button"
        aria-label="Blockquote"
        title="Blockquote"
        class="w-6 h-6 flex items-center justify-center rounded text-sm font-serif font-bold transition-colors"
        :class="blockquoteActive ? 'bg-primary-100 text-primary-700 dark:bg-primary-900 dark:text-primary-300' : 'text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-700'"
        @mousedown.prevent="editor?.chain().focus().toggleBlockquote().run()"
      >&ldquo;</button>

      <div class="w-px h-3.5 bg-gray-300 dark:bg-gray-600 mx-0.5" />

      <button
        type="button"
        aria-label="Bullet list"
        title="Bullet list"
        class="w-6 h-6 flex items-center justify-center rounded transition-colors"
        :class="bulletListActive ? 'bg-primary-100 text-primary-700 dark:bg-primary-900 dark:text-primary-300' : 'text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-700'"
        @mousedown.prevent="editor?.chain().focus().toggleBulletList().run()"
      >
        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>

      <button
        type="button"
        aria-label="Numbered list"
        title="Numbered list"
        class="w-6 h-6 flex items-center justify-center rounded transition-colors"
        :class="orderedListActive ? 'bg-primary-100 text-primary-700 dark:bg-primary-900 dark:text-primary-300' : 'text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-700'"
        @mousedown.prevent="editor?.chain().focus().toggleOrderedList().run()"
      >
        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <line x1="10" y1="6" x2="21" y2="6" stroke-linecap="round" stroke-width="2"/>
          <line x1="10" y1="12" x2="21" y2="12" stroke-linecap="round" stroke-width="2"/>
          <line x1="10" y1="18" x2="21" y2="18" stroke-linecap="round" stroke-width="2"/>
          <text x="3" y="7" font-size="5" fill="currentColor">1</text>
          <text x="3" y="13" font-size="5" fill="currentColor">2</text>
          <text x="3" y="19" font-size="5" fill="currentColor">3</text>
        </svg>
      </button>

      <div class="w-px h-3.5 bg-gray-300 dark:bg-gray-600 mx-0.5" />

      <div class="relative">
        <button
          type="button"
          :aria-label="linkLabel"
          :title="linkLabel"
          class="w-6 h-6 flex items-center justify-center rounded transition-colors"
          :class="linkActive ? 'bg-primary-100 text-primary-700 dark:bg-primary-900 dark:text-primary-300' : 'text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-700'"
          @mousedown.prevent="addLink"
        >
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
          </svg>
        </button>
        <div
          v-if="showLinkInput"
          role="dialog"
          :aria-label="linkLabel"
          class="absolute left-0 top-full mt-1 z-50 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg p-2 w-64"
        >
          <input
            ref="linkUrlInputRef"
            v-model="linkUrlDraft"
            type="text"
            placeholder="/about, #section or a web address"
            aria-label="Link to"
            class="w-full px-2 py-1 text-xs rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
            @keydown.enter.prevent="confirmLink"
            @keydown.escape.prevent="cancelLink"
          >
          <p v-if="linkUrlError" class="text-[11px] text-red-500 mt-1">{{ linkUrlError }}</p>
          <label class="flex items-center gap-1.5 mt-1.5 text-[11px] text-gray-600 dark:text-gray-300">
            <input v-model="linkNewTab" type="checkbox" class="rounded">
            Open in a new tab
          </label>
          <div class="flex justify-end gap-1.5 mt-1.5">
            <button type="button" class="px-2 py-0.5 text-[11px] text-gray-500 hover:text-gray-800 dark:hover:text-gray-200 transition-colors" @click="cancelLink">
              Cancel
            </button>
            <button type="button" class="px-2 py-0.5 text-[11px] rounded bg-primary-600 text-white hover:bg-primary-700 transition-colors" @click="confirmLink">
              {{ linkUrlDraft.trim() ? 'Apply' : 'Remove link' }}
            </button>
          </div>
        </div>
      </div>

      <button
        type="button"
        aria-label="Remove link"
        title="Remove link"
        class="w-6 h-6 flex items-center justify-center rounded text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
        @mousedown.prevent="editor?.chain().focus().unsetLink().run()"
      >
        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M18.364 5.636a9 9 0 010 12.728M5.636 18.364a9 9 0 010-12.728M3 3l18 18" />
        </svg>
      </button>

      <!-- AI improve button -->
      <div class="ml-auto relative">
        <button
          type="button"
          aria-label="Improve with AI"
          title="Improve with AI"
          :disabled="aiLoading"
          class="w-6 h-6 flex items-center justify-center rounded text-gray-400 hover:text-primary-500 hover:bg-gray-200 dark:hover:bg-gray-700 disabled:opacity-40 transition-colors"
          @mousedown.prevent="showAiMenu = !showAiMenu"
        >
          <span v-if="aiLoading" style="display:block;width:12px;height:12px;border:1.5px solid currentColor;border-top-color:transparent;border-radius:50%;animation:spin 0.8s linear infinite;" />
          <svg v-else class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" />
          </svg>
        </button>
        <div
          v-if="showAiMenu"
          class="absolute right-0 top-full mt-1 z-50 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg overflow-hidden"
          style="min-width: 120px;"
        >
          <button
            v-for="action in aiActions"
            :key="action.value"
            type="button"
            class="w-full text-left px-3 py-1.5 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
            @mousedown.prevent="triggerAi(action.value)"
          >
            {{ action.label }}
          </button>
        </div>
      </div>
    </div>

    <!-- Editable content area -->
    <EditorContent :editor="editor" class="nuxflow-richtext-input-content min-h-[80px] max-h-48 overflow-y-auto px-3 py-2 text-sm" />

    <!-- Where the link under the cursor goes: its text alone doesn't say. -->
    <div
      v-if="linkHref && !showLinkInput"
      data-testid="link-target"
      class="flex items-center gap-2 border-t border-gray-200 dark:border-gray-700 px-3 py-1.5 text-xs text-gray-500 dark:text-gray-400"
    >
      <span class="min-w-0 flex-1 break-all">Link goes to <span class="text-gray-800 dark:text-gray-200">{{ linkHref }}</span></span>
      <button type="button" class="shrink-0 font-medium text-primary-600 dark:text-primary-400 hover:underline" @mousedown.prevent @click="addLink">
        Edit
      </button>
    </div>

    <!-- AI alternatives -->
    <div v-if="aiAlternatives.length" class="border-t border-gray-200 dark:border-gray-700 px-3 py-2 space-y-1.5 bg-gray-50 dark:bg-gray-800/50">
      <p class="text-xs font-medium text-gray-500 dark:text-gray-400">Pick an alternative:</p>
      <button
        v-for="(alt, i) in aiAlternatives"
        :key="i"
        type="button"
        class="w-full text-left text-xs px-2.5 py-2 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 hover:border-primary-400 hover:bg-primary-50 dark:hover:bg-primary-950 transition-colors"
        @click="applyAiAlternative(alt)"
      >
        {{ alt }}
      </button>
      <button
        type="button"
        class="text-xs text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
        @click="dismissAlternatives()"
      >
        Dismiss
      </button>
    </div>
    <p
      v-else-if="aiError"
      class="border-t border-gray-200 dark:border-gray-700 px-3 py-2 text-xs text-red-500 flex items-center gap-2"
    >
      {{ aiError }}
      <button type="button" class="underline hover:no-underline" @click="dismissAlternatives()">Dismiss</button>
    </p>
  </div>
</template>

<style scoped>
.nuxflow-richtext-input-content :deep(.nuxflow-richtext-input-prose) {
  outline: none;
  color: #111827;
}
:where(.dark) .nuxflow-richtext-input-content :deep(.nuxflow-richtext-input-prose) {
  color: #f3f4f6;
}
.nuxflow-richtext-input-content :deep(a) { color: #3b82f6; text-decoration: underline; }
.nuxflow-richtext-input-content :deep(h2) { font-size: 1.125rem; font-weight: 700; margin: 0.5rem 0 0.25rem; }
.nuxflow-richtext-input-content :deep(h3) { font-size: 1rem; font-weight: 600; margin: 0.4rem 0 0.2rem; }
.nuxflow-richtext-input-content :deep(blockquote) { border-left: 3px solid #d1d5db; padding-left: 0.75rem; color: #6b7280; margin: 0.4rem 0; }
.nuxflow-richtext-input-content :deep(ul) { list-style: disc; padding-left: 1.25rem; }
.nuxflow-richtext-input-content :deep(ol) { list-style: decimal; padding-left: 1.25rem; }
.nuxflow-richtext-input-content :deep(p.is-editor-empty:first-child::before) {
  content: attr(data-placeholder);
  color: #9ca3af;
  pointer-events: none;
  float: left;
  height: 0;
}
@keyframes spin { to { transform: rotate(360deg); } }
</style>
