import { Extension, Mark, Node, mergeAttributes, textblockTypeInputRule } from '@tiptap/core'
import Image from '@tiptap/extension-image'
import { clampEmbedHeight, isSafeEmbedUrl } from '#shared/lib/editor-helpers'
import type { ImageAlign, ImageSize, TextAlignment } from '#shared/lib/editor-helpers'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    textAlign: {
      setTextAlign: (alignment: TextAlignment) => ReturnType
      unsetTextAlign: () => ReturnType
    }
    superscript: {
      toggleSuperscript: () => ReturnType
    }
    subscript: {
      toggleSubscript: () => ReturnType
    }
    taskList: {
      toggleTaskList: () => ReturnType
    }
  }
}

/**
 * Image node extended with editable caption, size (`sm` | `md` | `lg` | `full`),
 * and alignment (`left` | `center` | `right`).
 */
export const ExtendedImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      caption: {
        default: '',
        parseHTML: el => el.getAttribute('data-caption') ?? '',
        renderHTML: attrs => (attrs.caption ? { 'data-caption': String(attrs.caption) } : {}),
      },
      size: {
        default: 'full' as ImageSize,
        parseHTML: el => (el.getAttribute('data-size') as ImageSize) || 'full',
        renderHTML: attrs => (attrs.size && attrs.size !== 'full' ? { 'data-size': String(attrs.size) } : { 'data-size': 'full' }),
      },
      align: {
        default: 'center' as ImageAlign,
        parseHTML: el => (el.getAttribute('data-align') as ImageAlign) || 'center',
        renderHTML: attrs => ({ 'data-align': String(attrs.align || 'center') }),
      },
    }
  },
})

/**
 * Text alignment on paragraphs and headings (`left`, `center`, `right`).
 */
export const TextAlign = Extension.create({
  name: 'textAlign',

  addGlobalAttributes() {
    return [
      {
        types: ['heading', 'paragraph'],
        attributes: {
          textAlign: {
            default: null,
            parseHTML: (el) => {
              const align = el.style.textAlign
              return align === 'left' || align === 'center' || align === 'right' ? align : null
            },
            renderHTML: (attrs) => {
              if (!attrs.textAlign || attrs.textAlign === 'left') return {}
              return { style: `text-align: ${attrs.textAlign}` }
            },
          },
        },
      },
    ]
  },

  addCommands() {
    return {
      setTextAlign: (alignment: TextAlignment) => ({ commands }) => {
        const value = alignment === 'left' ? null : alignment
        return ['heading', 'paragraph'].every(type => commands.updateAttributes(type, { textAlign: value }))
      },
      unsetTextAlign: () => ({ commands }) => {
        return ['heading', 'paragraph'].every(type => commands.resetAttributes(type, 'textAlign'))
      },
    }
  },
})

/** Superscript mark (`<sup>`). Mutually exclusive with subscript. */
export const Superscript = Mark.create({
  name: 'superscript',
  excludes: 'subscript',

  parseHTML() {
    return [{ tag: 'sup' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['sup', mergeAttributes(HTMLAttributes), 0]
  },

  addCommands() {
    return {
      toggleSuperscript: () => ({ commands }) => commands.toggleMark(this.name),
    }
  },
})

/** Subscript mark (`<sub>`). Mutually exclusive with superscript. */
export const Subscript = Mark.create({
  name: 'subscript',
  excludes: 'superscript',

  parseHTML() {
    return [{ tag: 'sub' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['sub', mergeAttributes(HTMLAttributes), 0]
  },

  addCommands() {
    return {
      toggleSubscript: () => ({ commands }) => commands.toggleMark(this.name),
    }
  },
})

/** Task list container (`<ul class="nux-task-list">`). */
export const TaskList = Node.create({
  name: 'taskList',
  group: 'block list',
  content: 'taskItem+',

  parseHTML() {
    return [{ tag: 'ul[data-type="taskList"]', priority: 51 }, { tag: 'ul.nux-task-list', priority: 51 }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['ul', mergeAttributes(HTMLAttributes, { 'class': 'nux-task-list', 'data-type': 'taskList' }), 0]
  },

  addCommands() {
    return {
      toggleTaskList: () => ({ commands }) => commands.toggleList(this.name, 'taskItem'),
    }
  },
})

/** Individual task item with an interactive checkbox in the editor. */
export const TaskItem = Node.create({
  name: 'taskItem',
  content: 'paragraph block*',
  defining: true,

  addAttributes() {
    return {
      checked: {
        default: false,
        keepOnSplit: false,
        parseHTML: el => el.getAttribute('data-checked') === 'true' || Boolean(el.querySelector('input[type="checkbox"]:checked')),
        renderHTML: attrs => ({ 'data-checked': attrs.checked ? 'true' : 'false' }),
      },
    }
  },

  parseHTML() {
    return [{ tag: 'li[data-type="taskItem"]', priority: 51 }, { tag: 'li.nux-task-item', priority: 51 }]
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'li',
      mergeAttributes(HTMLAttributes, {
        'class': 'nux-task-item',
        'data-type': 'taskItem',
        'data-checked': node.attrs.checked ? 'true' : 'false',
      }),
      0,
    ]
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      const li = document.createElement('li')
      li.className = 'nux-task-item'
      li.dataset.type = 'taskItem'
      li.dataset.checked = node.attrs.checked ? 'true' : 'false'

      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.checked = Boolean(node.attrs.checked)
      checkbox.contentEditable = 'false'
      checkbox.addEventListener('change', () => {
        if (!editor.isEditable) {
          checkbox.checked = Boolean(node.attrs.checked)
          return
        }
        const pos = typeof getPos === 'function' ? getPos() : undefined
        if (typeof pos !== 'number') return
        editor.chain().focus(undefined, { scrollIntoView: false }).command(({ tr }) => {
          const current = tr.doc.nodeAt(pos)
          if (!current) return false
          tr.setNodeMarkup(pos, undefined, { ...current.attrs, checked: checkbox.checked })
          return true
        }).run()
      })

      const label = document.createElement('label')
      label.contentEditable = 'false'
      label.appendChild(checkbox)

      const content = document.createElement('div')
      content.className = 'nux-task-item-content'

      li.appendChild(label)
      li.appendChild(content)

      return {
        dom: li,
        contentDOM: content,
        update(updatedNode) {
          if (updatedNode.type !== node.type) return false
          li.dataset.checked = updatedNode.attrs.checked ? 'true' : 'false'
          checkbox.checked = Boolean(updatedNode.attrs.checked)
          return true
        },
      }
    }
  },

  addKeyboardShortcuts() {
    return {
      'Enter': () => this.editor.commands.splitListItem(this.name),
      'Shift-Tab': () => this.editor.commands.liftListItem(this.name),
      'Tab': () => this.editor.commands.sinkListItem(this.name),
    }
  },
})

/** Audio player block node (`audio`: `src`, `title`, `caption`). */
export const AudioNode = Node.create({
  name: 'audio',
  group: 'block',
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      src: { default: '' },
      title: { default: '' },
      caption: { default: '' },
    }
  },

  parseHTML() {
    return [{
      tag: 'figure[data-audio-src]',
      getAttrs: el => ({
        src: el.getAttribute('data-audio-src') ?? '',
        title: el.getAttribute('data-title') ?? '',
        caption: el.getAttribute('data-caption') ?? '',
      }),
    }]
  },

  renderHTML({ node }) {
    const src = String(node.attrs.src ?? '')
    const title = String(node.attrs.title ?? '')
    const caption = String(node.attrs.caption ?? '')
    return [
      'figure',
      { 'class': 'nux-editor-audio', 'data-audio-src': src, 'data-title': title, 'data-caption': caption },
      ...(title ? [['div', { class: 'nux-editor-audio-title' }, title]] : []),
      ['audio', { controls: 'true', preload: 'metadata', src }],
      ...(caption ? [['figcaption', {}, caption]] : []),
    ]
  },
})

/** General HTTPS iframe embed block node (`embed`: `url`, `title`, `height`). */
export const EmbedNode = Node.create({
  name: 'embed',
  group: 'block',
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      url: { default: '' },
      title: { default: '' },
      height: { default: 400 },
    }
  },

  parseHTML() {
    return [{
      tag: 'figure[data-embed-url]',
      getAttrs: el => ({
        url: el.getAttribute('data-embed-url') ?? '',
        title: el.getAttribute('data-title') ?? '',
        height: clampEmbedHeight(el.getAttribute('data-height')),
      }),
    }]
  },

  renderHTML({ node }) {
    const url = String(node.attrs.url ?? '')
    const title = String(node.attrs.title ?? '')
    const height = clampEmbedHeight(node.attrs.height)
    const safe = isSafeEmbedUrl(url)
    const inner = safe
      ? ['iframe', {
          src: url,
          title: title || 'Embedded content',
          style: `width:100%;height:${height}px;border:0`,
          sandbox: 'allow-scripts allow-same-origin allow-popups allow-presentation',
          loading: 'lazy',
        }]
      : ['div', { class: 'nux-editor-embed-placeholder' }, 'Invalid embed URL (must start with https://)']
    return [
      'figure',
      { 'class': 'nux-editor-embed', 'data-embed-url': url, 'data-title': title, 'data-height': String(height) },
      ['div', { class: 'nux-editor-embed-frame' }, inner],
      ...(title ? [['figcaption', {}, title]] : []),
    ]
  },
})

/**
 * Headings in a post's body start at 2: the title is already the page's heading 1, and a
 * second one muddles the outline for screen readers and search engines. Older content with
 * a heading 1 is left as it is.
 */
export const BODY_HEADING_LEVELS: [2, 3, 4] = [2, 3, 4]

/** A typed "# " makes a heading 2 (StarterKit's own rules start at "## " with these levels). */
export const HashToHeading2 = Extension.create({
  name: 'hashToHeading2',
  addInputRules() {
    const type = this.editor.schema.nodes.heading
    return type ? [textblockTypeInputRule({ find: /^#\s$/, type, getAttributes: { level: 2 } })] : []
  },
})

/** Pasted <h1>s become heading 2s instead of plain paragraphs. */
export function demotePastedH1(html: string): string {
  return html.replace(/<(\/?)h1(?=[\s>])/gi, '<$1h2')
}

/** Keys the editor hands to the find bar and "/" menu first; the handler returns true when it used one. */
export type EditorKey = 'ArrowUp' | 'ArrowDown' | 'Enter' | 'Tab' | 'Escape' | 'Mod-f'

/**
 * Lets the "/" menu take arrow keys, Enter and Escape while it's open, and Ctrl/Cmd+F open
 * the find bar instead of the browser's own (which can't replace). Runs before StarterKit's
 * Enter handling.
 */
export const EditorKeyCapture = Extension.create<{ onKey: (key: EditorKey) => boolean }>({
  name: 'nuxEditorKeyCapture',
  priority: 1000,
  addOptions() {
    return { onKey: () => false }
  },
  addKeyboardShortcuts() {
    const take = (key: EditorKey) => () => this.options.onKey(key)
    return {
      'ArrowUp': take('ArrowUp'),
      'ArrowDown': take('ArrowDown'),
      'Enter': take('Enter'),
      'Tab': take('Tab'),
      'Escape': take('Escape'),
      'Mod-f': take('Mod-f'),
    }
  },
})
