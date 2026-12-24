import { ulid } from 'ulid'
import { checkAgentCanvasBlocks } from '@nuxflow/canvas/ai'
import { htmlToTipTap } from './html-to-tiptap'
import { markdownToHtml } from '../../shared/lib/importers'

// What an MCP client may send as `content`, turned into what pages store. Stored content
// is either TipTap JSON (`{ type: 'doc' }`) or a Canvas document (`{ type: 'canvas',
// blocks }`) — renderTipTap() renders any string as nothing, so a string is never stored:
// before this, HTML sent over MCP published as a blank page.

export const MCP_CONTENT_FORMATS = ['auto', 'html', 'markdown', 'tiptap', 'canvas'] as const
export type McpContentFormat = typeof MCP_CONTENT_FORMATS[number]

export const MCP_CONTENT_DESCRIPTION = 'The body. Send HTML or Markdown as a string (converted to the rich-text format pages store), '
  + 'TipTap JSON ({"type":"doc","content":[...]}) or a Canvas page ({"type":"canvas","blocks":[...]}), '
  + 'where each block is {"id", "type", "props", "children"?} and list_canvas_blocks lists the types and their settings. '
  + 'When changing a Canvas page, send back the blocks you read with their ids: a block you keep keeps every setting you leave out. '
  + 'Use contentFormat to say which when it could be read either way.'

export const MCP_CONTENT_FORMAT_PROPERTY = {
  type: 'string',
  enum: [...MCP_CONTENT_FORMATS],
  description: 'How to read content (default "auto": JSON objects as they are; a string with HTML tags as HTML, otherwise as Markdown).',
}

/** `notes`: what was adjusted in a Canvas page (invalid settings left as they were…). */
type Normalized = { content: unknown; notes?: string[] } | { problem: string }

export interface NormalizeMcpContentOptions {
  /** The stored content the change is made on, so a Canvas page's blocks keep what they had. */
  existing?: unknown
}

const HTML_TAG = /<[a-z][a-z0-9]*(?:\s[^<>]*)?\/?>/i

function isTipTapDoc(value: unknown): boolean {
  const v = value as { type?: unknown; content?: unknown } | null
  return !!v && typeof v === 'object' && !Array.isArray(v) && v.type === 'doc' && (v.content === undefined || Array.isArray(v.content))
}

function isCanvasDoc(value: unknown): boolean {
  const v = value as { type?: unknown; blocks?: unknown } | null
  return !!v && typeof v === 'object' && !Array.isArray(v) && v.type === 'canvas' && Array.isArray(v.blocks)
    && v.blocks.every(b => !!b && typeof b === 'object' && typeof (b as { type?: unknown }).type === 'string')
}

/** A JSON string a client sent instead of an object (some clients stringify every argument). */
function parsedJson(text: string): unknown {
  const t = text.trim()
  if (!t.startsWith('{')) return undefined
  try {
    return JSON.parse(t)
  } catch {
    return undefined
  }
}

export function normalizeMcpContent(content: unknown, format: McpContentFormat = 'auto', opts: NormalizeMcpContentOptions = {}): Normalized {
  if (content === null || content === '') return { content: htmlToTipTap('') }

  const value = typeof content === 'string' && (format === 'auto' || format === 'tiptap' || format === 'canvas')
    ? parsedJson(content) ?? content
    : content

  if (typeof value === 'string') {
    if (format === 'tiptap' || format === 'canvas') return { problem: `content isn't valid ${format === 'tiptap' ? 'TipTap' : 'Canvas'} JSON.` }
    const html = format === 'html' || (format === 'auto' && HTML_TAG.test(value)) ? value : markdownToHtml(value)
    // htmlToTipTap() keeps the text of tags it doesn't model, which for these is code.
    return { content: htmlToTipTap(html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')) }
  }

  if (format !== 'canvas' && isTipTapDoc(value)) return { content: value }
  if (format !== 'tiptap' && isCanvasDoc(value)) {
    const checked = checkAgentCanvasBlocks((value as { blocks: unknown }).blocks, { existing: opts.existing, newId: ulid })
    if ('problem' in checked) return { problem: checked.problem }
    return { content: { ...(value as Record<string, unknown>), type: 'canvas', blocks: checked.blocks }, notes: checked.notes }
  }
  if (format === 'canvas' || (value as { type?: unknown } | null)?.type === 'canvas') {
    return { problem: 'a Canvas page must be {"type":"canvas","blocks":[...]}, where each block has a "type".' }
  }
  return { problem: 'content must be an HTML or Markdown string, TipTap JSON ({"type":"doc",...}) or a Canvas page ({"type":"canvas","blocks":[...]}).' }
}
