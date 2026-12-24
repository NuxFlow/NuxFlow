import type { CanvasBlockData, CanvasBlockDefinition, FieldSchema } from '../types'
import { CANVAS_BLOCKS } from '../blocks/definitions'
import { BLOCK_ANCHOR_PROP, BLOCK_HIDE_DESKTOP_PROP, BLOCK_HIDE_MOBILE_PROP, BLOCK_HIDE_TABLET_PROP, normalizeBlockAnchor } from '../utils/block-props'
import { normalizeAiField, safeAiUrl } from './blocks'

// The block library as an outside AI agent (MCP) sees it, and the check its Canvas pages
// go through on save. Different from the page generator's half (blocks.ts) on purpose: an
// agent usually sends back a page it read and changed, so this never renumbers blocks,
// never drops a block or setting it doesn't know but the stored page already had (a
// plugin's block, raw HTML, padding), and says what it adjusted instead of doing it
// silently. Pure TS, no Vue: the server uses it through '@nuxflow/canvas/ai'.

const HIDE_PROPS = [BLOCK_HIDE_MOBILE_PROP, BLOCK_HIDE_TABLET_PROP, BLOCK_HIDE_DESKTOP_PROP]
const SPACING_UNITS = new Set(['px', 'rem', '%'])
const BLOCK_ID_RE = /^[\w-]{1,64}$/
const MAX_BLOCKS = 500

// ── Catalog ───────────────────────────────────────────────────────────────────

export interface AgentBlockField {
  key: string
  label: string
  type: FieldSchema['type']
  /** How to write the value. */
  format: string
  options?: string[]
  min?: number
  max?: number
  hint?: string
  /** For a list: the fields of each item. */
  itemFields?: { key: string; label: string; type: FieldSchema['type'] }[]
}

export interface AgentBlockSummary {
  type: string
  name: string
  description: string
  category: CanvasBlockDefinition['category']
  hint?: string
  /** Site things the block shows (a form, membership tiers, events…), when it needs them. */
  needs?: string[]
  /** Slots it holds other blocks in (Columns: col1…col4). */
  slots?: string[]
  /** False for blocks a person normally sets up in the admin (raw HTML, the footer…). */
  suggested: boolean
}

export interface AgentBlockDetail extends AgentBlockSummary {
  fields: AgentBlockField[]
  defaultProps: Record<string, unknown>
  /** A block ready to put in a page's `blocks` (give it your own id or leave id out). */
  example: { type: string; props: Record<string, unknown>; children?: Record<string, unknown[]> }
}

function fieldFormat(f: FieldSchema): string {
  switch (f.type) {
    case 'select': return `one of ${(f.options ?? []).map(o => JSON.stringify(o.value)).join(', ')}`
    case 'toggle': return 'true or false'
    case 'number': return `number${f.min !== undefined || f.max !== undefined ? ` from ${f.min ?? '…'} to ${f.max ?? '…'}` : ''}`
    case 'color': return 'hex colour such as "#4f46e5"'
    case 'icon': return 'Lucide icon class such as "i-lucide-star"'
    case 'url': return 'a site path such as "/contact", or an https://, mailto: or tel: link'
    case 'richtext': return 'HTML: <h2>, <h3>, <p>, <ul>, <ol>, <li>, <strong>, <em>, <a href>'
    case 'textarea': return 'text, may be a few sentences'
    case 'image': return '{"url": "..."} with a URL from list_media or upload_media (width/height optional)'
    case 'images': return 'array of {"url": "...", "alt": "..."} with URLs from list_media'
    case 'spacing': return '{"top": 0, "right": 0, "bottom": 0, "left": 0, "unit": "px"} (unit px, rem or %)'
    case 'list': return f.fields?.length
      ? `array of {${f.fields.map(s => `"${s.key}"`).join(', ')}}`
      : 'array of strings'
    default: return 'text'
  }
}

function summary(def: CanvasBlockDefinition): AgentBlockSummary {
  return {
    type: def.id,
    name: def.name,
    description: def.description ?? '',
    category: def.category,
    ...(def.ai?.hint ? { hint: def.ai.hint } : {}),
    ...(def.ai?.requires?.length ? { needs: [...def.ai.requires] } : {}),
    ...(def.slots?.length ? { slots: def.slots.map(s => s.id) } : {}),
    suggested: !def.ai?.exclude,
  }
}

/** Every built-in block, one line of detail each. */
export function agentBlockCatalog(defs: CanvasBlockDefinition[] = CANVAS_BLOCKS): AgentBlockSummary[] {
  return defs.map(summary)
}

/** One block's fields, defaults and a ready-made example. */
export function agentBlockDetail(type: string, defs: CanvasBlockDefinition[] = CANVAS_BLOCKS): AgentBlockDetail | null {
  const def = defs.find(d => d.id === type)
  if (!def) return null
  // A key can have several fields whose choices depend on another setting (Columns'
  // widths by column count): shown once, with every choice.
  const fields: AgentBlockField[] = []
  for (const f of def.fields) {
    const seen = fields.find(x => x.key === f.key)
    if (seen) {
      const more = (f.options ?? []).map(o => o.value).filter(v => !seen.options?.includes(v))
      seen.options = [...(seen.options ?? []), ...more]
      seen.format = `one of ${seen.options.map(o => JSON.stringify(o)).join(', ')}`
      seen.hint = 'The choices that apply depend on the block\'s other settings.'
      continue
    }
    fields.push({
      key: f.key,
      label: f.label,
      type: f.type,
      format: fieldFormat(f),
      ...(f.options?.length ? { options: f.options.map(o => o.value) } : {}),
      ...(f.min !== undefined ? { min: f.min } : {}),
      ...(f.max !== undefined ? { max: f.max } : {}),
      ...(typeof f.ai === 'string' ? { hint: f.ai } : {}),
      ...(f.type === 'list' && f.fields?.length ? { itemFields: f.fields.map(s => ({ key: s.key, label: s.label, type: s.type })) } : {}),
    })
  }
  const defaultProps = JSON.parse(JSON.stringify(def.defaultProps)) as Record<string, unknown>
  return {
    ...summary(def),
    fields,
    defaultProps,
    example: { type: def.id, props: defaultProps, ...(def.slots?.length ? { children: Object.fromEntries(def.slots.map(s => [s.id, []])) } : {}) },
  }
}

// ── Checking a page an agent sends ───────────────────────────────────────────

function asString(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return undefined
}

function arrayOf(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      return Array.isArray(parsed) ? parsed : undefined
    } catch {
      return undefined
    }
  }
  return undefined
}

function imageValue(value: unknown): unknown {
  if (value === null || value === '') return ''
  const raw = typeof value === 'object' && value !== null ? value as Record<string, unknown> : { url: value }
  const url = safeAiUrl(raw.url)
  if (!url) return undefined
  const size = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.round(n) : undefined)
  const width = size(raw.width)
  const height = size(raw.height)
  return { url, ...(width ? { width } : {}), ...(height ? { height } : {}) }
}

/** One setting from the agent, checked against its field; undefined = not valid. */
export function agentFieldValue(f: FieldSchema, value: unknown): unknown {
  switch (f.type) {
    case 'text':
    case 'textarea':
    case 'richtext':
      return value === null ? '' : asString(value)
    case 'icon': {
      const s = value === null ? '' : asString(value)?.trim()
      return s !== undefined && /^[a-z0-9:-]{0,80}$/i.test(s) ? s : undefined
    }
    case 'url':
      return value === null ? '' : safeAiUrl(value)
    case 'image':
      return imageValue(value)
    case 'images': {
      const items = value === null ? [] : arrayOf(value)
      if (!items) return undefined
      const cleaned = items.flatMap((item) => {
        const raw = typeof item === 'object' && item !== null ? item as Record<string, unknown> : { url: item }
        const url = safeAiUrl(raw.url)
        return url ? [{ url, alt: asString(raw.alt) ?? '' }] : []
      })
      return JSON.stringify(cleaned)
    }
    case 'spacing': {
      if (!value || typeof value !== 'object') return undefined
      const v = value as Record<string, unknown>
      const sides = ['top', 'right', 'bottom', 'left'] as const
      if (!sides.every(s => typeof v[s] === 'number' && Number.isFinite(v[s])) || !SPACING_UNITS.has(String(v.unit))) return undefined
      return { top: v.top, right: v.right, bottom: v.bottom, left: v.left, unit: v.unit }
    }
    default:
      // number, toggle, select, colour and list: the same rules the page generator uses.
      return normalizeAiField(f, value, [])
  }
}

export type AgentCanvasCheck =
  | { blocks: CanvasBlockData[]; notes: string[] }
  | { problem: string }

export interface AgentCanvasOptions {
  /** The page as stored now: its blocks keep everything the agent didn't change. */
  existing?: unknown
  newId: () => string
  defs?: CanvasBlockDefinition[]
  /**
   * The site's global (synced) blocks. A `canvas-global` block must name one of them by
   * `templateId`, and its `templateName` is taken from here. Without the list a global
   * block may only stay as it is on the page.
   */
  globalBlocks?: { id: string; name: string }[]
}

const GLOBAL_BLOCK_TYPE = 'canvas-global'

function indexBlocks(blocks: unknown, out: Map<string, CanvasBlockData>): void {
  if (!Array.isArray(blocks)) return
  for (const b of blocks as CanvasBlockData[]) {
    if (!b || typeof b !== 'object' || typeof b.id !== 'string') continue
    out.set(b.id, b)
    for (const kids of Object.values(b.children ?? {})) indexBlocks(kids, out)
  }
}

class Refused extends Error {}

function applies(f: FieldSchema, props: Record<string, unknown>): boolean {
  try {
    return !f.condition || f.condition(props)
  } catch {
    return false
  }
}

/**
 * Checks a Canvas page's blocks from an agent. A block whose id is on the stored page
 * (same type) starts from its stored settings and children; a new one from its block's
 * defaults, like "add block" in the editor. Settings that aren't valid are left as they
 * were and listed in `notes`. Refuses an unknown block type, a slot the block doesn't
 * have, or a container inside a container.
 */
export function checkAgentCanvasBlocks(raw: unknown, opts: AgentCanvasOptions): AgentCanvasCheck {
  const defs = new Map((opts.defs ?? CANVAS_BLOCKS).map(d => [d.id, d]))
  const stored = new Map<string, CanvasBlockData>()
  indexBlocks((opts.existing as { blocks?: unknown } | null)?.blocks, stored)
  const used = new Set<string>()
  const notes: string[] = []
  let count = 0

  function visit(list: unknown, path: string, insideSlot: boolean): CanvasBlockData[] {
    if (!Array.isArray(list)) throw new Refused(`${path} must be an array of blocks.`)
    return list.map((item, i): CanvasBlockData => {
      const at = `${path}[${i}]`
      if (++count > MAX_BLOCKS) throw new Refused(`A page can have at most ${MAX_BLOCKS} blocks.`)
      if (!item || typeof item !== 'object' || typeof (item as { type?: unknown }).type !== 'string') {
        throw new Refused(`${at} must be an object with a "type".`)
      }
      const given = item as { id?: unknown; type: string; props?: unknown; children?: unknown }
      const def = defs.get(given.type)
      const before = typeof given.id === 'string' ? stored.get(given.id) : undefined
      const same = before?.type === given.type ? before : undefined
      // Not a built-in block: only kept when it's already on the page (a plugin's block).
      if (!def && !same) throw new Refused(`${at}: unknown block type "${given.type}". list_canvas_blocks shows the blocks you can use.`)
      if (def?.slots?.length && insideSlot) throw new Refused(`${at}: a "${given.type}" block can't go inside another block's slot.`)

      let id = typeof given.id === 'string' && BLOCK_ID_RE.test(given.id) ? given.id : ''
      if (id && used.has(id)) {
        notes.push(`${at}: the id "${id}" was used twice, so this block got a new one.`)
        id = ''
      }
      if (!id) id = opts.newId()
      used.add(id)

      const props: Record<string, unknown> = JSON.parse(JSON.stringify(same?.props ?? def?.defaultProps ?? {}))
      if (given.props !== undefined && (typeof given.props !== 'object' || given.props === null || Array.isArray(given.props))) {
        throw new Refused(`${at}.props must be an object.`)
      }
      // Settings that decide what the others mean (Columns' count) go first.
      const entries = Object.entries((given.props ?? {}) as Record<string, unknown>)
        .sort(([a], [b]) => Number(def?.fields.filter(f => f.key === b).length === 1) - Number(def?.fields.filter(f => f.key === a).length === 1))
      for (const [key, value] of entries) {
        const where = `${at}.props.${key}`
        if (!def) {
          props[key] = value
          continue
        }
        // The field that applies now first, then any other with this key.
        const candidates = def.fields.filter(f => f.key === key)
          .sort((a, b) => Number(applies(b, props)) - Number(applies(a, props)))
        if (candidates.length) {
          const checked = candidates.map(f => agentFieldValue(f, value)).find(v => v !== undefined)
          if (checked === undefined) notes.push(`${where} isn't valid (${fieldFormat(candidates[0]!)}), so ${same ? 'the old value was kept' : 'the default was used'}.`)
          else props[key] = checked
        } else if (key === BLOCK_ANCHOR_PROP) {
          props[key] = normalizeBlockAnchor(value)
        } else if (HIDE_PROPS.includes(key)) {
          if (typeof value === 'boolean') props[key] = value
          else notes.push(`${where} must be true or false.`)
        } else if (key in def.defaultProps || (same && key in same.props)) {
          props[key] = value
        } else {
          notes.push(`${where} isn't a setting of "${given.type}" and was left out.`)
        }
      }

      if (given.type === GLOBAL_BLOCK_TYPE) {
        const global = opts.globalBlocks?.find(g => g.id === props.templateId)
        if (global) props.templateName = global.name
        else if (!same || same.props.templateId !== props.templateId) {
          throw new Refused(`${at}: a global block needs the templateId of one of the site's global blocks (list_saved_blocks shows them).`)
        }
      }

      const block: CanvasBlockData = { id, type: given.type, props }
      const slots = def?.slots?.map(s => s.id)
      if (given.children !== undefined) {
        if (!slots?.length && def) throw new Refused(`${at}: a "${given.type}" block doesn't hold other blocks.`)
        if (!given.children || typeof given.children !== 'object' || Array.isArray(given.children)) throw new Refused(`${at}.children must be an object of slot → blocks.`)
        const children: Record<string, CanvasBlockData[]> = {}
        for (const [slot, kids] of Object.entries(given.children as Record<string, unknown>)) {
          if (slots && !slots.includes(slot)) throw new Refused(`${at}.children: "${given.type}" has no slot "${slot}" (it has ${slots.join(', ')}).`)
          children[slot] = visit(kids, `${at}.children.${slot}`, true)
        }
        block.children = children
        // A Columns block only shows col3/col4 when `columns` says so (as normalizeAiBlocks).
        const columnsField = def?.fields.find(f => f.key === 'columns' && f.type === 'select')
        if (columnsField) {
          const highest = Math.max(0, ...Object.entries(children).filter(([, k]) => k.length).map(([s]) => Number(/^col(\d)$/.exec(s)?.[1] ?? 0)))
          if (highest > Number(props.columns ?? 0) && columnsField.options?.some(o => o.value === String(highest))) {
            props.columns = String(highest)
            notes.push(`${at}.props.columns was raised to ${highest} so every filled column shows.`)
          }
        }
      } else if (same?.children) {
        // Left out = unchanged, so changing a Columns block's settings keeps what's in it.
        block.children = JSON.parse(JSON.stringify(same.children)) as Record<string, CanvasBlockData[]>
        for (const kids of Object.values(block.children)) for (const k of kids) used.add(k.id)
      }
      return block
    })
  }

  try {
    return { blocks: visit(raw, 'blocks', false), notes }
  } catch (err) {
    if (err instanceof Refused) return { problem: err.message }
    throw err
  }
}
