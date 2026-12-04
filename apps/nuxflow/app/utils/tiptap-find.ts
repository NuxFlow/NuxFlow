/**
 * Find and replace in the writing editor (content-editor audit F9), and the "/" menu's
 * item list (F10). Pure: they read a ProseMirror document, so they're unit-tested without
 * a browser.
 */
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

export interface TextRange { from: number, to: number }

/** Stands in for anything in a paragraph that isn't text (an inline image), so no match spans it. */
const NOT_TEXT = '￼'

/** Lower-cases one character at a time, keeping any character whose lower case is longer (positions must line up). */
function foldCase(s: string): string {
  let out = ''
  for (const c of s) {
    const lower = c.toLowerCase()
    out += lower.length === c.length ? lower : c
  }
  return out
}

/**
 * Every place `query` appears in the document's text, in document order. A match never
 * crosses from one paragraph (or heading, list item…) into the next.
 */
export function findMatches(doc: ProseMirrorNode, query: string, matchCase = false): TextRange[] {
  if (!query) return []
  const needle = matchCase ? query : foldCase(query)
  const found: TextRange[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    // One character per position inside the block, so an index is an offset.
    let text = ''
    node.forEach((child) => {
      text += child.isText ? child.text ?? '' : NOT_TEXT.repeat(child.nodeSize)
    })
    const hay = matchCase ? text : foldCase(text)
    let i = hay.indexOf(needle)
    while (i !== -1) {
      found.push({ from: pos + 1 + i, to: pos + 1 + i + needle.length })
      i = hay.indexOf(needle, i + needle.length)
    }
    return false
  })
  return found
}

// ── The "/" menu ──────────────────────────────────────────────────────────────

export type SlashItemId =
  | 'heading' | 'subheading' | 'small-heading' | 'paragraph'
  | 'bullet-list' | 'numbered-list' | 'task-list' | 'quote' | 'code' | 'divider' | 'table'
  | 'image' | 'video' | 'audio' | 'embed'

export interface SlashItem { id: SlashItemId, label: string, icon: string, keywords: string }

export const SLASH_ITEMS: SlashItem[] = [
  { id: 'heading', label: 'Heading', icon: 'i-lucide-heading-2', keywords: 'h2 title section' },
  { id: 'subheading', label: 'Subheading', icon: 'i-lucide-heading-3', keywords: 'h3' },
  { id: 'small-heading', label: 'Small heading', icon: 'i-lucide-heading-4', keywords: 'h4' },
  { id: 'paragraph', label: 'Text', icon: 'i-lucide-pilcrow', keywords: 'paragraph normal plain' },
  { id: 'bullet-list', label: 'Bullet list', icon: 'i-lucide-list', keywords: 'unordered points ul' },
  { id: 'numbered-list', label: 'Numbered list', icon: 'i-lucide-list-ordered', keywords: 'ordered ol steps' },
  { id: 'task-list', label: 'Checklist', icon: 'i-lucide-list-checks', keywords: 'task todo tick' },
  { id: 'quote', label: 'Quote', icon: 'i-lucide-text-quote', keywords: 'blockquote' },
  { id: 'code', label: 'Code block', icon: 'i-lucide-square-code', keywords: 'pre snippet' },
  { id: 'divider', label: 'Divider', icon: 'i-lucide-minus', keywords: 'line rule hr separator' },
  { id: 'table', label: 'Table', icon: 'i-lucide-table', keywords: 'grid rows columns' },
  { id: 'image', label: 'Image', icon: 'i-lucide-image', keywords: 'picture photo media' },
  { id: 'video', label: 'Video', icon: 'i-lucide-play-circle', keywords: 'youtube vimeo stream' },
  { id: 'audio', label: 'Audio', icon: 'i-lucide-volume-2', keywords: 'sound podcast mp3' },
  { id: 'embed', label: 'Embed', icon: 'i-lucide-code-2', keywords: 'spotify soundcloud figma loom iframe' },
]

/**
 * What's typed after "/" at the start of an otherwise empty line, or null when the menu
 * shouldn't show (no slash, text before it, or more than a couple of words after it).
 */
export function slashQuery(textBeforeCursor: string): string | null {
  const m = /^\/([\p{L}\p{N}][\p{L}\p{N} ]{0,23})?$/u.exec(textBeforeCursor)
  return m ? (m[1] ?? '') : null
}

/** The menu's items for a query: names starting with it first, then any word that does. */
export function filterSlashItems(query: string): SlashItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return SLASH_ITEMS
  const words = (item: SlashItem) => `${item.label} ${item.keywords}`.toLowerCase().split(/\s+/)
  const starts = SLASH_ITEMS.filter(i => i.label.toLowerCase().startsWith(q))
  const rest = SLASH_ITEMS.filter(i => !starts.includes(i) && words(i).some(w => w.startsWith(q)))
  return [...starts, ...rest]
}
