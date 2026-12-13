<script setup lang="ts">
import { useEditor, EditorContent } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import Highlight from '@tiptap/extension-highlight'
import { TableKit } from '@tiptap/extension-table'
import { parseDirectVideoUrl, parseVideoUrl } from '@nuxflow/canvas/video'
import {
  clampEmbedHeight,
  countWordsAndReadingTime,
  deriveImageAltText,
  isSafeEmbedUrl,
} from '#shared/lib/editor-helpers'
import type { ImageAlign, ImageSize } from '#shared/lib/editor-helpers'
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

const isMediaModalOpen = ref(false)
const mediaModalKind = ref<'image' | 'audio' | 'video'>('image')
const pastePlainText = ref(false)
const editorText = ref('')
const { run } = useAdminAction()
const toast = useToast()

// Images pasted or dropped into the editor are uploaded to the media library and
// inserted by URL. Base64 images are switched off below (`allowBase64: false`), so a
// pasted screenshot or a Word/Google Docs paste with embedded pictures can never put the
// image itself into the post (and so into the database).
function imageFilesOf(data: DataTransfer | null | undefined): File[] {
  return Array.from(data?.files ?? []).filter(f => f.type.startsWith('image/'))
}

async function uploadAndInsertImages(files: File[], pos?: number) {
  for (const file of files) {
    const fd = new FormData()
    fd.append('file', file)
    const result = await run(
      () => $fetch<{ url: string }>('/api/v1/media/upload', { method: 'POST', body: fd }),
      { errorTitle: `Couldn't upload ${file.name || 'the image'}` },
    )
    if (!result || !editor.value) continue
    const image = {
      type: 'image',
      attrs: {
        src: result.url,
        alt: deriveImageAltText(file.name),
        caption: '',
        size: 'full',
        align: 'center',
      },
    }
    if (pos !== undefined) editor.value.chain().focus().insertContentAt(pos, image).run()
    else editor.value.chain().focus().insertContent(image).run()
    // Select the newly inserted image so its properties bar (alt text, caption, size, align) opens immediately.
    const nodePos = Math.max(0, editor.value.state.selection.from - 1)
    if (editor.value.state.doc.nodeAt(nodePos)?.type.name === 'image') {
      editor.value.commands.setNodeSelection(nodePos)
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────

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
const findSummary = computed(() => {
  if (!findBar.query.value) return ''
  const n = findBar.matches.value.length
  return n ? `${findBar.current.value + 1} of ${n}` : 'No matches'
})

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
    case 'image': openMediaModal('image'); break
    case 'video': openVideoPanel(); break
    case 'audio': openAudioPanel(); break
    case 'embed': openEmbedPanel(); break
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

const isCodeBlockActive = computed(() => editor.value?.isActive('codeBlock') ?? false)

const codeBlockLanguage = computed({
  get() {
    return (editor.value?.getAttributes('codeBlock').language as string | undefined) ?? ''
  },
  set(lang: string) {
    editor.value?.chain().focus().updateAttributes('codeBlock', { language: lang || null }).run()
  },
})

// ── Selected image properties ─────────────────────────────────────────────────

const isImageActive = computed(() => editor.value?.isActive('image') ?? false)

const imageAlt = computed({
  get: () => String(editor.value?.getAttributes('image').alt ?? ''),
  set: (alt: string) => {
    editor.value?.commands.updateAttributes('image', { alt })
  },
})

const imageCaption = computed({
  get: () => String(editor.value?.getAttributes('image').caption ?? ''),
  set: (caption: string) => {
    editor.value?.commands.updateAttributes('image', { caption })
  },
})

const imageSize = computed<ImageSize>({
  get: () => (editor.value?.getAttributes('image').size as ImageSize | undefined) ?? 'full',
  set: (size: ImageSize) => {
    editor.value?.commands.updateAttributes('image', { size })
  },
})

const imageAlign = computed<ImageAlign>({
  get: () => (editor.value?.getAttributes('image').align as ImageAlign | undefined) ?? 'center',
  set: (align: ImageAlign) => {
    editor.value?.commands.updateAttributes('image', { align })
  },
})

function removeSelectedImage() {
  editor.value?.chain().focus().deleteSelection().run()
}

// ── Media picker modal ────────────────────────────────────────────────────────

function openMediaModal(kind: 'image' | 'audio' | 'video') {
  mediaModalKind.value = kind
  isMediaModalOpen.value = true
}

function onMediaSelect(file: { url: string; altText?: string; caption?: string }) {
  if (mediaModalKind.value === 'audio') {
    audioSrcDraft.value = file.url
    if (!audioTitleDraft.value && file.altText) audioTitleDraft.value = file.altText
    if (!audioCaptionDraft.value && file.caption) audioCaptionDraft.value = file.caption
    isMediaModalOpen.value = false
    return
  }
  if (mediaModalKind.value === 'video') {
    videoUrlDraft.value = file.url
    if (!videoCaptionDraft.value && file.caption) videoCaptionDraft.value = file.caption
    isMediaModalOpen.value = false
    return
  }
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
  isMediaModalOpen.value = false
}

// ── Video ─────────────────────────────────────────────────────────────────────
// A YouTube, Vimeo, Cloudflare Stream, or self-hosted video link, inserted as a
// `video` node (utils/tiptap-video.ts).

const showVideoPanel = ref(false)
const videoUrlDraft = ref('')
const videoCaptionDraft = ref('')
const videoUrlError = ref('')

function openVideoPanel() {
  showAudioPanel.value = false
  showEmbedPanel.value = false
  videoUrlDraft.value = ''
  videoCaptionDraft.value = ''
  videoUrlError.value = ''
  showVideoPanel.value = true
}

function insertVideo() {
  const url = videoUrlDraft.value.trim()
  if (!parseVideoUrl(url) && !parseDirectVideoUrl(url)) {
    videoUrlError.value = 'Paste a YouTube, Vimeo, Cloudflare Stream, or direct video (.mp4/.webm) link.'
    return
  }
  // Shorts are vertical.
  const aspectRatio = /youtube\.com\/shorts\//i.test(url) ? '9:16' : '16:9'
  editor.value?.chain().focus().insertContent({ type: 'video', attrs: { url, caption: videoCaptionDraft.value.trim(), aspectRatio } }).run()
  showVideoPanel.value = false
}

// ── Audio ─────────────────────────────────────────────────────────────────────

const showAudioPanel = ref(false)
const audioSrcDraft = ref('')
const audioTitleDraft = ref('')
const audioCaptionDraft = ref('')
const audioError = ref('')

function openAudioPanel() {
  showVideoPanel.value = false
  showEmbedPanel.value = false
  audioSrcDraft.value = ''
  audioTitleDraft.value = ''
  audioCaptionDraft.value = ''
  audioError.value = ''
  showAudioPanel.value = true
}

function insertAudio() {
  const src = audioSrcDraft.value.trim()
  if (!src || /^(?:javascript|data|vbscript):/i.test(src)) {
    audioError.value = 'Enter an audio URL or choose an audio file from the Media Library.'
    return
  }
  editor.value?.chain().focus().insertContent({
    type: 'audio',
    attrs: {
      src,
      title: audioTitleDraft.value.trim(),
      caption: audioCaptionDraft.value.trim(),
    },
  }).run()
  showAudioPanel.value = false
}

// ── General Embed ─────────────────────────────────────────────────────────────

const showEmbedPanel = ref(false)
const embedUrlDraft = ref('')
const embedTitleDraft = ref('')
const embedHeightDraft = ref(400)
const embedError = ref('')

function openEmbedPanel() {
  showVideoPanel.value = false
  showAudioPanel.value = false
  embedUrlDraft.value = ''
  embedTitleDraft.value = ''
  embedHeightDraft.value = 400
  embedError.value = ''
  showEmbedPanel.value = true
}

function insertEmbed() {
  const url = embedUrlDraft.value.trim()
  if (!isSafeEmbedUrl(url)) {
    embedError.value = 'Enter a valid public https:// embed URL (for example Spotify, SoundCloud, Figma, or Loom).'
    return
  }
  editor.value?.chain().focus().insertContent({
    type: 'embed',
    attrs: {
      url,
      title: embedTitleDraft.value.trim(),
      height: clampEmbedHeight(embedHeightDraft.value),
    },
  }).run()
  showEmbedPanel.value = false
}

// ── AI modals ─────────────────────────────────────────────────────────────────

const showGenerateModal = ref(false)
const showGrammarPanel = ref(false)

// ── Toolbar definition ────────────────────────────────────────────────────────

const { tools } = useTipTapToolbar(editor, {
  onInsertImage: () => openMediaModal('image'),
  onInsertVideo: openVideoPanel,
  onInsertAudio: openAudioPanel,
  onInsertEmbed: openEmbedPanel,
  onSetLink: () => linkPanel.setLink(),
  onFind: () => findBar.show(),
  pastePlainText,
  onTogglePastePlainText: () => { pastePlainText.value = !pastePlainText.value },
})
</script>

<template>
  <div class="flex flex-col min-h-[400px]">
    <!-- Toolbar -->
    <div
      v-if="editor && !readonly"
      class="flex flex-wrap items-center gap-0.5 px-3 py-2 border-b border-gray-200 dark:border-gray-800 bg-gray-50/80 dark:bg-gray-900/50"
    >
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
          @click="showGenerateModal = true"
        />
        <UButton
          icon="i-lucide-spell-check"
          size="xs"
          :color="showGrammarPanel ? 'primary' : 'neutral'"
          :variant="showGrammarPanel ? 'soft' : 'ghost'"
          aria-label="Grammar & spell check"
          title="Grammar & spell check"
          @click="showGrammarPanel = !showGrammarPanel"
        />
      </div>
    </div>

    <!-- Selected image properties bar -->
    <div
      v-if="isImageActive && !readonly"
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

    <!-- Link panel -->
    <div
      v-if="linkPanel.showLinkPanel.value"
      class="border-b border-gray-200 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/30 px-4 py-3"
    >
      <div class="flex items-center gap-2">
        <input
          :ref="(el) => { linkPanel.linkUrlInputRef.value = el as HTMLInputElement | null }"
          v-model="linkPanel.linkUrlDraft.value"
          type="text"
          placeholder="A page's name, /about, #section or a web address"
          aria-label="Link to"
          class="flex-1 min-w-0 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
          @keydown.enter.prevent="linkPanel.confirmLink()"
          @keydown.escape.prevent="linkPanel.cancelLink()"
        >
        <label class="flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300 shrink-0">
          <input v-model="linkPanel.linkNewTab.value" type="checkbox" class="rounded">
          New tab
        </label>
        <UButton size="xs" variant="ghost" @click="linkPanel.cancelLink()">Cancel</UButton>
        <UButton size="xs" color="primary" @click="linkPanel.confirmLink()">{{ linkPanel.linkUrlDraft.value.trim() ? 'Apply' : 'Remove link' }}</UButton>
      </div>
      <div class="flex flex-wrap items-center gap-x-4 gap-y-1 mt-2 text-xs text-gray-600 dark:text-gray-300">
        <label class="flex items-center gap-1.5" title="Tells search engines you don't vouch for the page you link to">
          <input v-model="linkPanel.linkNofollow.value" type="checkbox" class="rounded" data-testid="link-nofollow">
          No-follow
        </label>
        <label class="flex items-center gap-1.5" title="For paid, sponsored and affiliate links (Google asks for this)">
          <input v-model="linkPanel.linkSponsored.value" type="checkbox" class="rounded" data-testid="link-sponsored">
          Sponsored or affiliate
        </label>
        <label class="flex items-center gap-1.5">
          <input v-model="linkPanel.linkButton.value" type="checkbox" class="rounded" data-testid="link-button">
          Show as a button
        </label>
      </div>
      <p v-if="linkPanel.linkUrlError.value" class="text-xs text-red-500 mt-1.5">{{ linkPanel.linkUrlError.value }}</p>
      <ul v-if="linkPanel.suggestions.value.length" class="mt-2 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 divide-y divide-gray-100 dark:divide-gray-700" aria-label="Pages and posts">
        <li v-for="s in linkPanel.suggestions.value" :key="s.id">
          <button type="button" class="w-full text-left px-2 py-1.5 text-sm hover:bg-gray-50 dark:hover:bg-gray-700 flex items-center justify-between gap-2" @click="linkPanel.pickSuggestion(s)">
            <span class="truncate">{{ s.title }}</span>
            <span class="text-xs text-gray-400 shrink-0">{{ s.type }} · {{ s.path }}</span>
          </button>
        </li>
      </ul>
    </div>

    <!-- Find and replace -->
    <div
      v-if="findBar.open.value && !readonly"
      class="border-b border-gray-200 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/30 px-4 py-2.5 flex flex-wrap items-center gap-2"
      role="search"
      aria-label="Find and replace"
    >
      <input
        :ref="(el) => { findBar.findInputRef.value = el as HTMLInputElement | null }"
        v-model="findBar.query.value"
        type="text"
        placeholder="Find"
        aria-label="Find"
        class="w-44 px-2 py-1 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
        @keydown.enter.prevent="findBar.step($event.shiftKey ? -1 : 1)"
        @keydown.escape.prevent="findBar.close()"
      >
      <span class="text-xs text-gray-500 min-w-16" data-testid="find-count" aria-live="polite">{{ findSummary }}</span>
      <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-chevron-up" aria-label="Previous match" :disabled="!findBar.matches.value.length" @click="findBar.step(-1)" />
      <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-chevron-down" aria-label="Next match" :disabled="!findBar.matches.value.length" @click="findBar.step(1)" />
      <label class="flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300">
        <input v-model="findBar.matchCase.value" type="checkbox" class="rounded">
        Match case
      </label>
      <input
        v-model="findBar.replacement.value"
        type="text"
        placeholder="Replace with"
        aria-label="Replace with"
        class="w-44 px-2 py-1 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
        @keydown.enter.prevent="findBar.replaceCurrent()"
        @keydown.escape.prevent="findBar.close()"
      >
      <UButton size="xs" variant="outline" :disabled="!findBar.matches.value.length" @click="findBar.replaceCurrent()">Replace</UButton>
      <UButton size="xs" variant="outline" :disabled="!findBar.matches.value.length" @click="replaceAllMatches">Replace all</UButton>
      <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-x" aria-label="Close find" class="ml-auto" @click="findBar.close()" />
    </div>

    <!-- Video panel -->
    <div
      v-if="showVideoPanel"
      class="border-b border-gray-200 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/30 px-4 py-3 space-y-2"
    >
      <div class="flex flex-wrap items-center gap-2">
        <input
          v-model="videoUrlDraft"
          type="text"
          placeholder="YouTube, Vimeo, Cloudflare Stream, or .mp4/.webm link"
          aria-label="Video link"
          class="flex-1 min-w-48 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
          @keydown.enter.prevent="insertVideo()"
          @keydown.escape.prevent="showVideoPanel = false"
        >
        <UButton size="xs" variant="outline" icon="i-lucide-folder-open" @click="openMediaModal('video')">Library</UButton>
        <input
          v-model="videoCaptionDraft"
          type="text"
          placeholder="Caption (optional)"
          aria-label="Video caption"
          class="flex-1 min-w-40 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
          @keydown.enter.prevent="insertVideo()"
          @keydown.escape.prevent="showVideoPanel = false"
        >
        <UButton size="xs" variant="ghost" @click="showVideoPanel = false">Cancel</UButton>
        <UButton size="xs" color="primary" @click="insertVideo()">Insert video</UButton>
      </div>
      <p v-if="videoUrlError" class="text-xs text-red-500">{{ videoUrlError }}</p>
    </div>

    <!-- Audio panel -->
    <div
      v-if="showAudioPanel"
      class="border-b border-gray-200 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/30 px-4 py-3 space-y-2"
    >
      <div class="flex flex-wrap items-center gap-2">
        <input
          v-model="audioSrcDraft"
          type="text"
          placeholder="Audio file URL (.mp3, .wav, .ogg, .m4a)"
          aria-label="Audio URL"
          class="flex-1 min-w-48 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
          @keydown.enter.prevent="insertAudio()"
          @keydown.escape.prevent="showAudioPanel = false"
        >
        <UButton size="xs" variant="outline" icon="i-lucide-folder-open" @click="openMediaModal('audio')">Library</UButton>
        <input
          v-model="audioTitleDraft"
          type="text"
          placeholder="Title (optional)"
          aria-label="Audio title"
          class="w-40 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
          @keydown.enter.prevent="insertAudio()"
          @keydown.escape.prevent="showAudioPanel = false"
        >
        <input
          v-model="audioCaptionDraft"
          type="text"
          placeholder="Caption (optional)"
          aria-label="Audio caption"
          class="w-40 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
          @keydown.enter.prevent="insertAudio()"
          @keydown.escape.prevent="showAudioPanel = false"
        >
        <UButton size="xs" variant="ghost" @click="showAudioPanel = false">Cancel</UButton>
        <UButton size="xs" color="primary" @click="insertAudio()">Insert audio</UButton>
      </div>
      <p v-if="audioError" class="text-xs text-red-500">{{ audioError }}</p>
    </div>

    <!-- General embed panel -->
    <div
      v-if="showEmbedPanel"
      class="border-b border-gray-200 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/30 px-4 py-3 space-y-2"
    >
      <div class="flex flex-wrap items-center gap-2">
        <input
          v-model="embedUrlDraft"
          type="url"
          placeholder="https:// embed URL (Spotify, SoundCloud, Figma, Loom…)"
          aria-label="Embed URL"
          class="flex-1 min-w-52 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
          @keydown.enter.prevent="insertEmbed()"
          @keydown.escape.prevent="showEmbedPanel = false"
        >
        <input
          v-model="embedTitleDraft"
          type="text"
          placeholder="Title / caption (optional)"
          aria-label="Embed title"
          class="w-44 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
          @keydown.enter.prevent="insertEmbed()"
          @keydown.escape.prevent="showEmbedPanel = false"
        >
        <input
          v-model.number="embedHeightDraft"
          type="number"
          min="120"
          max="1200"
          step="20"
          aria-label="Embed height in pixels"
          title="Height (px)"
          class="w-20 px-2 py-1.5 text-sm rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
        >
        <UButton size="xs" variant="ghost" @click="showEmbedPanel = false">Cancel</UButton>
        <UButton size="xs" color="primary" @click="insertEmbed()">Insert embed</UButton>
      </div>
      <p v-if="embedError" class="text-xs text-red-500">{{ embedError }}</p>
    </div>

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

    <!-- "/" menu: things to insert, shown under the cursor -->
    <Teleport to="body">
      <div
        v-if="slashMenu.open.value && !readonly"
        class="fixed z-50 w-60 max-h-72 overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-lg py-1"
        :style="{ top: `${slashMenu.position.value.top}px`, left: `${slashMenu.position.value.left}px` }"
        role="listbox"
        aria-label="Insert"
        data-testid="slash-menu"
        @mousedown.prevent
      >
        <button
          v-for="(item, i) in slashMenu.items.value"
          :key="item.id"
          type="button"
          role="option"
          :aria-selected="i === slashMenu.active.value"
          class="w-full flex items-center gap-2 px-3 py-1.5 text-sm text-left text-gray-700 dark:text-gray-200"
          :class="i === slashMenu.active.value ? 'bg-primary-50 dark:bg-primary-950/40 text-primary-700 dark:text-primary-300' : 'hover:bg-gray-50 dark:hover:bg-gray-800'"
          @mouseenter="slashMenu.active.value = i"
          @click="slashMenu.pick(item)"
        >
          <UIcon :name="item.icon" class="w-4 h-4 shrink-0" />
          {{ item.label }}
        </button>
      </div>
    </Teleport>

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

    <!-- Media Modal -->
    <UModal
      v-model:open="isMediaModalOpen"
      :title="mediaModalKind === 'audio' ? 'Select Audio' : mediaModalKind === 'video' ? 'Select Video' : 'Select Media'"
    >
      <template #body>
        <EditorMediaPicker :key="mediaModalKind" :kind="mediaModalKind" @select="onMediaSelect" />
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

<style>
.nux-editor-prose {
  outline: none;
  min-height: 320px;
  line-height: 1.75;
  color: #111827;
}
.dark .nux-editor-prose { color: #f3f4f6; }

.nux-editor-prose p.is-empty:first-child::before {
  content: attr(data-placeholder);
  color: #9ca3af;
  pointer-events: none;
  float: left;
  height: 0;
}

.nux-editor-prose > * + * { margin-top: 0.75rem; }
.nux-editor-prose p { margin: 0; }
/* Find and replace (useFindReplace.ts, CSS Custom Highlight API). */
::highlight(nux-find) { background-color: #fde68a; color: inherit; }
::highlight(nux-find-current) { background-color: #f59e0b; color: #111827; }
.nux-editor-prose a { color: #047857; text-decoration: underline; }
.dark .nux-editor-prose a { color: #00dc82; }
.nux-editor-prose a.nux-button { display: inline-block; padding: .5rem 1.1rem; border-radius: var(--ui-radius, .375rem); background: var(--ui-primary); color: #fff; text-decoration: none; font-weight: 600; }
.nux-editor-prose .nux-editor-video { margin: 1rem 0; }
.nux-editor-prose .nux-editor-video-frame { position: relative; width: 100%; max-height: 480px; border-radius: 8px; overflow: hidden; background: #000; }
.nux-editor-prose .nux-editor-video-frame iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; pointer-events: none; }
.nux-editor-prose .nux-editor-video-placeholder { display: flex; align-items: center; justify-content: center; color: #9ca3af; font-size: 0.875rem; }
.nux-editor-prose .nux-editor-video figcaption { margin-top: 0.5rem; text-align: center; font-size: 0.875rem; color: #6b7280; }
.nux-editor-prose .nux-editor-video.ProseMirror-selectednode .nux-editor-video-frame { outline: 2px solid var(--nuxflow-primary, #00dc82); }

.nux-editor-prose .nux-editor-audio {
  margin: 1rem 0;
  padding: 0.75rem 1rem;
  border-radius: 0.75rem;
  border: 1px solid rgba(0, 0, 0, 0.1);
  background: rgba(0, 0, 0, 0.02);
}
.dark .nux-editor-prose .nux-editor-audio {
  border-color: rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.03);
}
.nux-editor-prose .nux-editor-audio-title { font-size: 0.875rem; font-weight: 600; margin-bottom: 0.5rem; }
.nux-editor-prose .nux-editor-audio audio { width: 100%; display: block; }
.nux-editor-prose .nux-editor-audio figcaption,
.nux-editor-prose .nux-editor-embed figcaption { margin-top: 0.5rem; text-align: center; font-size: 0.875rem; color: #6b7280; }
.nux-editor-prose .nux-editor-audio.ProseMirror-selectednode,
.nux-editor-prose .nux-editor-embed.ProseMirror-selectednode .nux-editor-embed-frame { outline: 2px solid var(--nuxflow-primary, #00dc82); }

.nux-editor-prose .nux-editor-embed { margin: 1rem 0; }
.nux-editor-prose .nux-editor-embed-frame { border-radius: 8px; overflow: hidden; border: 1px solid rgba(0, 0, 0, 0.1); }
.dark .nux-editor-prose .nux-editor-embed-frame { border-color: rgba(255, 255, 255, 0.12); }
.nux-editor-prose .nux-editor-embed-frame iframe { pointer-events: none; display: block; }
.nux-editor-prose .nux-editor-embed-placeholder { padding: 2rem; text-align: center; color: #9ca3af; font-size: 0.875rem; }

.nux-editor-prose h1 { font-size: 2rem; font-weight: 700; line-height: 1.2; }
.nux-editor-prose h2 { font-size: 1.5rem; font-weight: 700; line-height: 1.3; }
.nux-editor-prose h3 { font-size: 1.25rem; font-weight: 600; line-height: 1.4; }
.nux-editor-prose h4 { font-size: 1.125rem; font-weight: 600; }
.nux-editor-prose strong { font-weight: 700; }
.nux-editor-prose em { font-style: italic; }
.nux-editor-prose s { text-decoration: line-through; }
.nux-editor-prose sup { font-size: 0.75em; vertical-align: super; line-height: 0; }
.nux-editor-prose sub { font-size: 0.75em; vertical-align: sub; line-height: 0; }
.nux-editor-prose code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.875em;
  background: rgba(0,0,0,.06);
  padding: .1em .35em;
  border-radius: .25rem;
}
.dark .nux-editor-prose code { background: rgba(255,255,255,.1); }
.nux-editor-prose pre {
  background: #1e293b;
  color: #e2e8f0;
  padding: 1rem 1.25rem;
  border-radius: .5rem;
  overflow-x: auto;
  font-size: .875rem;
}
.nux-editor-prose pre code { background: none; padding: 0; }
.nux-editor-prose blockquote {
  border-left: 3px solid #00dc82;
  padding-left: 1rem;
  color: #6b7280;
  font-style: italic;
}
.nux-editor-prose ul { list-style: disc; padding-left: 1.5rem; }
.nux-editor-prose ol { list-style: decimal; padding-left: 1.5rem; }
.nux-editor-prose li + li { margin-top: .25rem; }
.nux-editor-prose ul.nux-task-list { list-style: none; padding-left: 0.25rem; }
.nux-editor-prose li.nux-task-item { display: flex; align-items: flex-start; gap: 0.5rem; }
.nux-editor-prose li.nux-task-item > label { flex-shrink: 0; margin-top: 0.25rem; cursor: pointer; }
.nux-editor-prose li.nux-task-item > .nux-task-item-content { flex: 1; min-width: 0; }
.nux-editor-prose li.nux-task-item[data-checked="true"] > .nux-task-item-content { text-decoration: line-through; opacity: 0.65; }
.nux-editor-prose hr { border: none; border-top: 1px solid rgba(0,0,0,.12); margin: 1.5rem 0; }
.dark .nux-editor-prose hr { border-top-color: rgba(255,255,255,.12); }

.nux-editor-prose img {
  max-width: 100%;
  height: auto;
  border-radius: 0.5rem;
  margin-top: 1rem;
  margin-bottom: 1rem;
  display: block;
  cursor: pointer;
}
.nux-editor-prose img.ProseMirror-selectednode {
  outline: 2px solid var(--nuxflow-primary, #00dc82);
  outline-offset: 2px;
}
.nux-editor-prose img[data-size="sm"] { max-width: 280px; }
.nux-editor-prose img[data-size="md"] { max-width: 480px; }
.nux-editor-prose img[data-size="lg"] { max-width: 720px; }
.nux-editor-prose img[data-size="full"] { width: 100%; }
.nux-editor-prose img[data-align="left"] { margin-left: 0; margin-right: auto; }
.nux-editor-prose img[data-align="center"] { margin-left: auto; margin-right: auto; }
.nux-editor-prose img[data-align="right"] { margin-left: auto; margin-right: 0; }

.nux-editor-prose a {
  color: #00dc82;
  text-decoration: underline;
  cursor: pointer;
}
.nux-editor-prose u {
  text-decoration: underline;
}
.nux-editor-prose mark {
  background-color: rgba(253, 224, 71, 0.4);
  border-radius: 0.125rem;
  padding: 0.1em 0.2em;
}
.dark .nux-editor-prose mark {
  background-color: rgba(253, 224, 71, 0.3);
  color: #f3f4f6;
}

/* Table styles */
.nux-editor-prose table {
  border-collapse: collapse;
  table-layout: fixed;
  width: 100%;
  margin: 1.5rem 0;
  overflow: hidden;
}

.nux-editor-prose th,
.nux-editor-prose td {
  border: 1px solid #e5e7eb;
  padding: 0.5rem 0.75rem;
  min-width: 1em;
  position: relative;
  text-align: left;
  vertical-align: top;
}

.dark .nux-editor-prose th,
.dark .nux-editor-prose td {
  border-color: #374151;
}

.nux-editor-prose th {
  background-color: #f9fafb;
  font-weight: 600;
}

.dark .nux-editor-prose th {
  background-color: #1f2937;
}

.nux-editor-prose .selectedCell::after {
  background: rgba(59, 130, 246, 0.08);
  content: "";
  left: 0; right: 0; top: 0; bottom: 0;
  pointer-events: none;
  position: absolute;
  z-index: 2;
}

.nux-editor-prose .column-resize-handle {
  background-color: #3b82f6;
  bottom: -2px;
  position: absolute;
  right: -2px;
  top: 0;
  width: 4px;
  z-index: 10;
  cursor: col-resize;
}
</style>
