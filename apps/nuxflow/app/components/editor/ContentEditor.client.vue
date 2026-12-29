<script setup lang="ts">
// The rich-text (TipTap) editor for posts and prose pages. The toolbar's buttons are
// useTipTapToolbar(), links useLinkPanel(), find and replace useFindReplace(), the "/" menu
// useSlashMenu(), the AI bar over a selection useTipTapAiSelectionBar(), pasted images
// useEditorImageUpload(); the bars and panels are components/editor/rich-text/.
import { useEditor, EditorContent } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import Highlight from '@tiptap/extension-highlight'
import { TableKit } from '@tiptap/extension-table'
import { countWordsAndReadingTime } from '#shared/lib/editor-helpers'
import { EmailLinks } from '@nuxflow/canvas/email-links'
import { VideoNode } from '~/utils/tiptap-video'
import type { SlashItem } from '~/utils/tiptap-find'
import type { EditorKey } from '~/utils/tiptap-extensions'
import {
  AudioNode,
  BODY_HEADING_LEVELS,
  demotePastedH1,
  EditorKeyCapture,
  EmbedNode,
  ExtendedImage,
  HashToHeading2,
  Subscript,
  Superscript,
  TaskItem,
  TaskList,
  TextAlign,
} from '~/utils/tiptap-extensions'

const props = defineProps<{
  modelValue: unknown
  /** The person can't change this item: the text is shown, not editable, and there's no toolbar. */
  readonly?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>()

const pastePlainText = ref(false)
const editorText = ref('')
const toast = useToast()
const { imageFilesOf, uploadAndInsertImages } = useEditorImageUpload(() => editor.value)

const editor = useEditor({
  extensions: [
    // StarterKit v3 already bundles Link and Underline — configure them here rather
    // than adding the separate extensions too (a duplicate is what TipTap warns about).
    StarterKit.configure({
      heading: { levels: BODY_HEADING_LEVELS },
      link: {
        openOnClick: false,
        autolink: true,
        defaultProtocol: 'https',
        // TipTap's default puts target="_blank" on every link; a link opens in a new tab
        // only when the author ticks it in the link panel.
        HTMLAttributes: { target: null, rel: null },
      },
    }),
    EmailLinks,
    ExtendedImage.configure({
      inline: true,
      allowBase64: false,
    }),
    TextAlign,
    Superscript,
    Subscript,
    TaskList,
    TaskItem,
    HashToHeading2,
    // Handed to onEditorKey (below) at key time, after the find bar and "/" menu exist.
    EditorKeyCapture.configure({ onKey: key => onEditorKey(key) }),
    Placeholder.configure({ placeholder: 'Start writing your content here… (type / to insert something)' }),
    Highlight,
    VideoNode,
    AudioNode,
    EmbedNode,
    TableKit.configure({
      table: {
        resizable: true,
      },
    }),
  ],
  content: (props.modelValue as object) ?? { type: 'doc', content: [{ type: 'paragraph' }] },
  editable: !props.readonly,
  editorProps: {
    attributes: { class: 'nux-editor-prose' },
    transformPastedHTML: demotePastedH1,
    handlePaste(view, event) {
      const files = imageFilesOf(event.clipboardData)
      if (files.length) {
        event.preventDefault()
        void uploadAndInsertImages(files)
        return true
      }
      if (pastePlainText.value) {
        const plain = event.clipboardData?.getData('text/plain')
        if (plain) {
          event.preventDefault()
          view.dispatch(view.state.tr.insertText(plain))
          return true
        }
      }
      return false
    },
    handleDrop(view, event, _slice, moved) {
      if (moved) return false
      const files = imageFilesOf(event.dataTransfer)
      if (!files.length) return false
      event.preventDefault()
      const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
      void uploadAndInsertImages(files, pos)
      return true
    },
  },
  onBlur() {
    slashMenu.hide()
  },
  onCreate({ editor: e }) {
    editorText.value = e.getText()
  },
  onUpdate({ editor: e }) {
    editorText.value = e.getText()
    emit('update:modelValue', e.getJSON())
    if (!props.readonly) slashMenu.update(e)
    if (findBar.open.value) findBar.refresh()
  },
  // `aiBar` is defined just below this call — safe because TipTap only invokes
  // `onSelectionUpdate` later, well after both consts in this module have been assigned
  // (see the comment above `aiBar`'s declaration).
  onSelectionUpdate({ editor: e }) {
    if (props.readonly) return
    aiBar.handleSelectionUpdate(e)
    slashMenu.update(e)
  },
})

// Selection-tracking/positioning logic for the floating AI toolbar that appears above a
// text selection. Declared right after `editor` (not destructured) because the
// `onSelectionUpdate` callback passed to `useEditor` above already references `aiBar` by
// name — that's a forward reference that only works because the callback isn't actually
// invoked until well after this line has run.
const aiBar = useTipTapAiSelectionBar(editor)

// Link-insert panel — replaces window.prompt() with an inline panel matching the rest of
// this toolbar's chrome.
const linkPanel = useLinkPanel(editor)

// Find and replace (Ctrl/Cmd+F or the toolbar) and the "/" insert menu.
const findBar = useFindReplace(editor)
const slashMenu = useSlashMenu(editor, runSlashItem)

function onEditorKey(key: EditorKey): boolean {
  if (props.readonly) return false
  if (key === 'Mod-f') {
    findBar.show()
    return true
  }
  return slashMenu.onKey(key)
}

function replaceAllMatches() {
  const n = findBar.replaceAll()
  if (n) toast.add({ title: `Replaced ${n} ${n === 1 ? 'match' : 'matches'}`, description: 'Undo puts them all back.', color: 'success' })
}

function runSlashItem(item: SlashItem, e: NonNullable<typeof editor.value>) {
  const c = e.chain().focus()
  switch (item.id) {
    case 'heading': c.setHeading({ level: 2 }).run(); break
    case 'subheading': c.setHeading({ level: 3 }).run(); break
    case 'small-heading': c.setHeading({ level: 4 }).run(); break
    case 'paragraph': c.setParagraph().run(); break
    case 'bullet-list': c.toggleBulletList().run(); break
    case 'numbered-list': c.toggleOrderedList().run(); break
    case 'task-list': c.toggleTaskList().run(); break
    case 'quote': c.toggleBlockquote().run(); break
    case 'code': c.toggleCodeBlock().run(); break
    case 'divider': c.setHorizontalRule().run(); break
    case 'table': c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); break
    case 'image': isImagePickerOpen.value = true; break
    case 'video': openInsertPanel('video'); break
    case 'audio': openInsertPanel('audio'); break
    case 'embed': openInsertPanel('embed'); break
  }
}

watch(() => props.modelValue, (val) => {
  if (!editor.value || !val) return
  if (JSON.stringify(editor.value.getJSON()) !== JSON.stringify(val)) {
    editor.value.commands.setContent(val as object, { emitUpdate: false })
    editorText.value = editor.value.getText()
  }
})

// Whether the person may edit is known only once the item has loaded, after the editor exists.
watch(() => props.readonly, (ro) => {
  editor.value?.setEditable(!ro, false)
})

onBeforeUnmount(() => {
  editor.value?.destroy()
})

const wordStats = computed(() => countWordsAndReadingTime(editorText.value))
const isImageActive = computed(() => editor.value?.isActive('image') ?? false)

// ── Inserting an image from the library ───────────────────────────────────────

const isImagePickerOpen = ref(false)

function onImageSelect(file: { url: string; altText?: string; caption?: string }) {
  editor.value?.chain().focus().insertContent({
    type: 'image',
    attrs: {
      src: file.url,
      alt: file.altText || '',
      caption: file.caption || '',
      size: 'full',
      align: 'center',
    },
  }).run()
  isImagePickerOpen.value = false
}

// ── Video, audio and embed panels: one open at a time ─────────────────────────
// The key remounts the panel on every open, so it always starts empty.

const insertPanel = ref<'video' | 'audio' | 'embed' | null>(null)
const insertPanelKey = ref(0)

function openInsertPanel(kind: 'video' | 'audio' | 'embed') {
  insertPanel.value = kind
  insertPanelKey.value++
}

// ── AI modals ─────────────────────────────────────────────────────────────────

const showGenerateModal = ref(false)
const showGrammarPanel = ref(false)

// ── Toolbar definition ────────────────────────────────────────────────────────

const { tools } = useTipTapToolbar(editor, {
  onInsertImage: () => { isImagePickerOpen.value = true },
  onInsertVideo: () => openInsertPanel('video'),
  onInsertAudio: () => openInsertPanel('audio'),
  onInsertEmbed: () => openInsertPanel('embed'),
  onSetLink: () => linkPanel.setLink(),
  onFind: () => findBar.show(),
  pastePlainText,
  onTogglePastePlainText: () => { pastePlainText.value = !pastePlainText.value },
})
</script>

<template>
  <div class="flex flex-col min-h-[400px]">
    <EditorRichTextToolbar
      v-if="editor && !readonly"
      :editor="editor"
      :tools="tools"
      :grammar-open="showGrammarPanel"
      @generate="showGenerateModal = true"
      @toggle-grammar="showGrammarPanel = !showGrammarPanel"
    />

    <EditorRichTextImageBar v-if="editor && isImageActive && !readonly" :editor="editor" />

    <EditorRichTextLinkBar
      v-if="linkPanel.showLinkPanel.value"
      v-model:url="linkPanel.linkUrlDraft.value"
      v-model:new-tab="linkPanel.linkNewTab.value"
      v-model:nofollow="linkPanel.linkNofollow.value"
      v-model:sponsored="linkPanel.linkSponsored.value"
      v-model:button="linkPanel.linkButton.value"
      :error="linkPanel.linkUrlError.value"
      :suggestions="linkPanel.suggestions.value"
      :input-ref="(el) => { linkPanel.linkUrlInputRef.value = el as HTMLInputElement | null }"
      @confirm="linkPanel.confirmLink()"
      @cancel="linkPanel.cancelLink()"
      @pick="linkPanel.pickSuggestion"
    />

    <EditorRichTextFindBar
      v-if="findBar.open.value && !readonly"
      v-model:query="findBar.query.value"
      v-model:replacement="findBar.replacement.value"
      v-model:match-case="findBar.matchCase.value"
      :match-count="findBar.matches.value.length"
      :current="findBar.current.value"
      :input-ref="(el) => { findBar.findInputRef.value = el as HTMLInputElement | null }"
      @step="findBar.step"
      @replace="findBar.replaceCurrent()"
      @replace-all="replaceAllMatches"
      @close="findBar.close()"
    />

    <template v-if="editor">
      <EditorRichTextVideoPanel v-if="insertPanel === 'video'" :key="insertPanelKey" :editor="editor" @close="insertPanel = null" />
      <EditorRichTextAudioPanel v-else-if="insertPanel === 'audio'" :key="insertPanelKey" :editor="editor" @close="insertPanel = null" />
      <EditorRichTextEmbedPanel v-else-if="insertPanel === 'embed'" :key="insertPanelKey" :editor="editor" @close="insertPanel = null" />
    </template>

    <!-- Grammar panel -->
    <EditorGrammarPanel
      v-if="showGrammarPanel"
      :editor="editor"
      @close="showGrammarPanel = false"
    />

    <!-- Editable area -->
    <div class="flex-1 px-5 py-4" :class="{ 'cursor-text': !readonly }" @click="!readonly && editor?.commands.focus()">
      <EditorContent :editor="editor" class="h-full" />
    </div>

    <!-- Where the link under the cursor goes: its text alone doesn't say. Sticky (above
         the page's own save bar, which only narrow screens have), so it shows on a long post. -->
    <div
      v-if="linkPanel.currentHref.value && !linkPanel.showLinkPanel.value && !readonly"
      data-testid="link-target"
      class="sticky bottom-8 md:bottom-6 lg:-bottom-6 z-10 flex items-center gap-2 px-4 py-1.5 border-t border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 text-xs text-gray-500 dark:text-gray-400"
    >
      <span class="min-w-0 truncate" :title="linkPanel.currentHref.value">Link goes to <span class="text-gray-800 dark:text-gray-200">{{ linkPanel.currentHref.value }}</span></span>
      <UButton size="xs" variant="ghost" icon="i-lucide-pencil" @mousedown.prevent @click="linkPanel.setLink()">Edit</UButton>
    </div>

    <!-- Footer: word count & reading time -->
    <div
      v-if="editor"
      class="flex items-center justify-between gap-2 px-4 py-1.5 border-t border-gray-200 dark:border-gray-800 bg-gray-50/60 dark:bg-gray-900/40 text-xs text-gray-500 dark:text-gray-400"
    >
      <div class="flex items-center gap-3">
        <span>{{ wordStats.words }} {{ wordStats.words === 1 ? 'word' : 'words' }}</span>
        <span>·</span>
        <span>{{ wordStats.readingMinutes }} min read</span>
      </div>
      <span v-if="pastePlainText" class="text-primary-600 dark:text-primary-400 font-medium">
        Paste as plain text ON
      </span>
    </div>

    <EditorRichTextSlashMenu
      v-if="slashMenu.open.value && !readonly"
      :items="slashMenu.items.value"
      :active="slashMenu.active.value"
      :position="slashMenu.position.value"
      @hover="(i) => { slashMenu.active.value = i }"
      @pick="slashMenu.pick"
    />

    <!-- Floating AI toolbar — appears above text selections. Not while the link bar is open:
         it sat on top of the toolbar and the link box (QA GAP-004). -->
    <Teleport to="body">
      <div
        v-if="aiBar.showAiSelectionBar.value && aiBar.aiSelectionText.value && !linkPanel.showLinkPanel.value"
        class="ai-selection-bar"
        :style="aiBar.aiBarStyle.value"
        @mousedown.prevent
      >
        <EditorAiToolbar
          :selected-text="aiBar.aiSelectionText.value"
          @replace="aiBar.onAiReplace"
        />
      </div>
    </Teleport>

    <UModal v-model:open="isImagePickerOpen" title="Select Media">
      <template #body>
        <EditorMediaPicker kind="image" @select="onImageSelect" />
      </template>
    </UModal>

    <!-- AI Generate Modal -->
    <UModal v-model:open="showGenerateModal" title="Generate content with AI">
      <template #body>
        <EditorGenerateModal
          :editor="editor"
          @close="showGenerateModal = false"
          @update:model-value="emit('update:modelValue', $event)"
        />
      </template>
    </UModal>
  </div>
</template>

<style src="../../assets/css/editor-prose.css"></style>
