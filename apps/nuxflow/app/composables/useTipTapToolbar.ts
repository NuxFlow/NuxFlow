import type { Editor } from '@tiptap/vue-3'
// The extensions' command types (toggleHighlight, insertTable, ...) are added to
// TipTap's chain by module augmentation, which needs each extension in the program.
import type {} from '@tiptap/starter-kit'
import type {} from '@tiptap/extension-highlight'
import type {} from '@tiptap/extension-table'
import type {} from '~/utils/tiptap-extensions'

export interface ToolItem {
  icon: string
  label: string
  action: () => void
  active?: boolean
  disabled?: boolean
}

export interface ToolGroup {
  group: string
  items: ToolItem[]
}

/**
 * Derives the prose toolbar's button groups from live editor state (active marks/nodes).
 * Extracted from ContentEditor.client.vue — same spirit as useLinkPanel/
 * useTipTapAiSelectionBar there: this is pure derived data with no DOM/lifecycle of its
 * own, so it doesn't need to live inline with the TipTap instance setup.
 */
export function useTipTapToolbar(
  editor: Ref<Editor | undefined>,
  opts: {
    onInsertImage: () => void
    onInsertVideo: () => void
    onInsertAudio: () => void
    onInsertEmbed: () => void
    onSetLink: () => void
    onFind: () => void
    pastePlainText: Ref<boolean>
    onTogglePastePlainText: () => void
  },
) {
  const tools = computed((): ToolGroup[] => {
    const e = editor.value
    if (!e) return []
    return [
      {
        group: 'history',
        items: [
          { icon: 'i-lucide-undo-2', label: 'Undo', action: () => e.chain().focus().undo().run() },
          { icon: 'i-lucide-redo-2', label: 'Redo', action: () => e.chain().focus().redo().run() },
        ],
      },
      {
        group: 'headings',
        items: [
          { icon: 'i-lucide-pilcrow', label: 'Paragraph', active: e.isActive('paragraph'), action: () => e.chain().focus().setParagraph().run() },
          { icon: 'i-lucide-heading-2', label: 'Heading', active: e.isActive('heading', { level: 2 }), action: () => e.chain().focus().toggleHeading({ level: 2 }).run() },
          { icon: 'i-lucide-heading-3', label: 'Subheading', active: e.isActive('heading', { level: 3 }), action: () => e.chain().focus().toggleHeading({ level: 3 }).run() },
          { icon: 'i-lucide-heading-4', label: 'Small heading', active: e.isActive('heading', { level: 4 }), action: () => e.chain().focus().toggleHeading({ level: 4 }).run() },
        ],
      },
      {
        group: 'marks',
        items: [
          { icon: 'i-lucide-bold', label: 'Bold', active: e.isActive('bold'), action: () => e.chain().focus().toggleBold().run() },
          { icon: 'i-lucide-italic', label: 'Italic', active: e.isActive('italic'), action: () => e.chain().focus().toggleItalic().run() },
          { icon: 'i-lucide-underline', label: 'Underline', active: e.isActive('underline'), action: () => e.chain().focus().toggleUnderline().run() },
          { icon: 'i-lucide-strikethrough', label: 'Strikethrough', active: e.isActive('strike'), action: () => e.chain().focus().toggleStrike().run() },
          { icon: 'i-lucide-highlighter', label: 'Highlight', active: e.isActive('highlight'), action: () => e.chain().focus().toggleHighlight().run() },
          { icon: 'i-lucide-code', label: 'Inline code', active: e.isActive('code'), action: () => e.chain().focus().toggleCode().run() },
          { icon: 'i-lucide-superscript', label: 'Superscript', active: e.isActive('superscript'), action: () => e.chain().focus().toggleSuperscript().run() },
          { icon: 'i-lucide-subscript', label: 'Subscript', active: e.isActive('subscript'), action: () => e.chain().focus().toggleSubscript().run() },
          // Text pasted from Word, or a heading/list/quote wanted back as plain text: drops
          // every mark (bold, links, colours…) and turns blocks back into paragraphs.
          { icon: 'i-lucide-remove-formatting', label: 'Clear formatting', action: () => e.chain().focus().unsetAllMarks().clearNodes().run() },
        ],
      },
      {
        group: 'align',
        items: [
          { icon: 'i-lucide-align-left', label: 'Align left', active: e.isActive({ textAlign: 'left' }), action: () => e.chain().focus().setTextAlign('left').run() },
          { icon: 'i-lucide-align-center', label: 'Align center', active: e.isActive({ textAlign: 'center' }), action: () => e.chain().focus().setTextAlign('center').run() },
          { icon: 'i-lucide-align-right', label: 'Align right', active: e.isActive({ textAlign: 'right' }), action: () => e.chain().focus().setTextAlign('right').run() },
        ],
      },
      {
        group: 'links',
        items: [
          { icon: 'i-lucide-link', label: e.isActive('link') ? 'Edit link' : 'Link', active: e.isActive('link'), action: () => opts.onSetLink() },
          ...(e.isActive('link') ? [
            { icon: 'i-lucide-unlink', label: 'Remove Link', action: () => e.chain().focus().unsetLink().run() },
          ] : []),
        ],
      },
      {
        group: 'blocks',
        items: [
          { icon: 'i-lucide-list', label: 'Bullet list', active: e.isActive('bulletList'), action: () => e.chain().focus().toggleBulletList().run() },
          { icon: 'i-lucide-list-ordered', label: 'Ordered list', active: e.isActive('orderedList'), action: () => e.chain().focus().toggleOrderedList().run() },
          { icon: 'i-lucide-list-checks', label: 'Task list', active: e.isActive('taskList'), action: () => e.chain().focus().toggleTaskList().run() },
          { icon: 'i-lucide-text-quote', label: 'Blockquote', active: e.isActive('blockquote'), action: () => e.chain().focus().toggleBlockquote().run() },
          { icon: 'i-lucide-square-code', label: 'Code block', active: e.isActive('codeBlock'), action: () => e.chain().focus().toggleCodeBlock().run() },
          { icon: 'i-lucide-minus', label: 'Divider', action: () => e.chain().focus().setHorizontalRule().run() },
        ],
      },
      {
        group: 'tables',
        items: [
          { icon: 'i-lucide-table', label: 'Insert Table', action: () => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
          ...(e.isActive('table') ? [
            { icon: 'i-lucide-between-horizontal-start', label: 'Add Row Above', action: () => e.chain().focus().addRowBefore().run() },
            { icon: 'i-lucide-between-horizontal-end', label: 'Add Row Below', action: () => e.chain().focus().addRowAfter().run() },
            { icon: 'i-lucide-between-vertical-start', label: 'Add Column Left', action: () => e.chain().focus().addColumnBefore().run() },
            { icon: 'i-lucide-between-vertical-end', label: 'Add Column Right', action: () => e.chain().focus().addColumnAfter().run() },
            { icon: 'i-lucide-square-minus', label: 'Delete Row', action: () => e.chain().focus().deleteRow().run() },
            { icon: 'i-lucide-square-minus', label: 'Delete Column', action: () => e.chain().focus().deleteColumn().run() },
            { icon: 'i-lucide-trash-2', label: 'Delete Table', action: () => e.chain().focus().deleteTable().run() },
          ] : []),
        ],
      },
      {
        group: 'inserts',
        items: [
          { icon: 'i-lucide-image', label: 'Insert Image', action: () => opts.onInsertImage() },
          { icon: 'i-lucide-play-circle', label: 'Insert Video', action: () => opts.onInsertVideo() },
          { icon: 'i-lucide-volume-2', label: 'Insert Audio', action: () => opts.onInsertAudio() },
          { icon: 'i-lucide-code-2', label: 'Insert Embed', action: () => opts.onInsertEmbed() },
        ],
      },
      {
        group: 'find',
        items: [
          { icon: 'i-lucide-search', label: 'Find and replace', action: () => opts.onFind() },
        ],
      },
      {
        group: 'paste',
        items: [
          {
            icon: 'i-lucide-clipboard-type',
            label: opts.pastePlainText.value ? 'Paste as plain text (ON)' : 'Paste as plain text',
            active: opts.pastePlainText.value,
            action: () => opts.onTogglePastePlainText(),
          },
        ],
      },
    ]
  })

  return { tools }
}
