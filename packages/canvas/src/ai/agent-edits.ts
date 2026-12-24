import type { CanvasBlockData } from '../types'

// Editing a Canvas page block by block from an outside agent (MCP `edit_canvas_page`,
// plan 25 D3). The agent addresses blocks by their ids (from `get_canvas_page`) and sends
// a short list of edits instead of the whole page. applyAgentPageEdits() turns them into
// a page *outline*: every block keeps its id and type, with only the settings the agent
// changed in `props`. checkAgentCanvasBlocks() then rebuilds each kept block from its
// stored settings and checks the changes against the block definitions, exactly as for a
// whole page sent to update_content, so both ways in share one set of rules.
//
// Pure TS, no Vue imports (server-safe through '@nuxflow/canvas/ai').

export interface AgentPageEdit {
  op: 'update' | 'insert' | 'remove' | 'move'
  /** update/remove/move: the block's id. */
  id?: string
  /** update: only the settings to change. */
  props?: Record<string, unknown>
  /** insert: the new block ({ type, props?, children? }), as in update_content's blocks. */
  block?: { type?: unknown; props?: unknown; children?: unknown }
  /** insert/move: the block (in the same list) it goes after; left out = the start of the list. */
  after?: string
  /** insert/move: a block with slots (Columns) to put it in, and which slot. Left out = the page itself. */
  parent?: string
  slot?: string
}

export type AgentPageEditResult =
  | { blocks: unknown[]; changes: string[] }
  | { problem: string }

export const MAX_AGENT_PAGE_EDITS = 50

interface OutlineBlock {
  id: string
  type: string
  props: Record<string, unknown>
  children?: Record<string, OutlineBlock[]>
}

class EditRefused extends Error {}

function outline(blocks: unknown): OutlineBlock[] {
  if (!Array.isArray(blocks)) return []
  return (blocks as CanvasBlockData[])
    .filter(b => b && typeof b === 'object' && typeof b.id === 'string' && typeof b.type === 'string')
    .map(b => ({
      id: b.id,
      type: b.type,
      props: {},
      ...(b.children ? { children: Object.fromEntries(Object.entries(b.children).map(([slot, kids]) => [slot, outline(kids)])) } : {}),
    }))
}

function find(list: OutlineBlock[], id: string): { list: OutlineBlock[]; index: number; block: OutlineBlock } | null {
  for (let i = 0; i < list.length; i++) {
    const block = list[i]!
    if (block.id === id) return { list, index: i, block }
    for (const kids of Object.values(block.children ?? {})) {
      const hit = find(kids, id)
      if (hit) return hit
    }
  }
  return null
}

function contains(block: OutlineBlock, id: string): boolean {
  return Object.values(block.children ?? {}).some(kids => kids.some(k => k.id === id || contains(k, id)))
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * Applies an agent's edits to the stored page's outline. Refuses the whole list on the
 * first edit that can't be done (unknown id, a slot that isn't there…), so nothing is
 * half-applied; the agent reads the page again and resends.
 */
export function applyAgentPageEdits(stored: unknown, edits: AgentPageEdit[], opts: { newId: () => string }): AgentPageEditResult {
  const root = outline(stored)
  const changes: string[] = []
  if (!Array.isArray(edits) || !edits.length) return { problem: 'Send at least one edit.' }
  if (edits.length > MAX_AGENT_PAGE_EDITS) return { problem: `Send at most ${MAX_AGENT_PAGE_EDITS} edits at once.` }

  const target = (edit: AgentPageEdit, at: string) => {
    if (typeof edit.id !== 'string' || !edit.id) throw new EditRefused(`${at}: "id" is needed.`)
    const hit = find(root, edit.id)
    if (!hit) throw new EditRefused(`${at}: no block with id "${edit.id}" on the page. get_canvas_page lists them.`)
    return hit
  }

  /** The list a block goes into: the page, or one slot of a container. */
  const listFor = (edit: AgentPageEdit, at: string): OutlineBlock[] => {
    if (edit.parent === undefined || edit.parent === '') {
      if (edit.slot) throw new EditRefused(`${at}: "slot" needs a "parent".`)
      return root
    }
    const parent = find(root, edit.parent)
    if (!parent) throw new EditRefused(`${at}: no block with id "${edit.parent}" to put it in.`)
    if (typeof edit.slot !== 'string' || !edit.slot) throw new EditRefused(`${at}: say which "slot" of ${edit.parent} (e.g. col1).`)
    parent.block.children ??= {}
    // A slot the block doesn't have is refused by the page check, with the slots it has.
    parent.block.children[edit.slot] ??= []
    return parent.block.children[edit.slot]!
  }

  const indexAfter = (list: OutlineBlock[], after: string | undefined, at: string): number => {
    if (after === undefined || after === '') return 0
    const i = list.findIndex(b => b.id === after)
    if (i < 0) throw new EditRefused(`${at}: "${after}" isn't in that list, so nothing can go after it.`)
    return i + 1
  }

  try {
    edits.forEach((edit, n) => {
      const at = `edits[${n}]`
      if (!isRecord(edit)) throw new EditRefused(`${at} must be an object.`)
      switch (edit.op) {
        case 'update': {
          const { block } = target(edit, at)
          if (!isRecord(edit.props) || !Object.keys(edit.props).length) throw new EditRefused(`${at}: "props" needs the settings to change.`)
          Object.assign(block.props, edit.props)
          changes.push(`Changed ${Object.keys(edit.props).join(', ')} on ${block.type} ${block.id}`)
          return
        }
        case 'remove': {
          const hit = target(edit, at)
          hit.list.splice(hit.index, 1)
          changes.push(`Removed ${hit.block.type} ${hit.block.id}`)
          return
        }
        case 'insert': {
          if (!isRecord(edit.block) || typeof edit.block.type !== 'string') throw new EditRefused(`${at}: "block" needs a "type".`)
          const list = listFor(edit, at)
          const made: OutlineBlock = { ...(edit.block as unknown as OutlineBlock), id: opts.newId() }
          list.splice(indexAfter(list, edit.after, at), 0, made)
          changes.push(`Added ${made.type} ${made.id}${edit.parent ? ` in ${edit.parent} ${edit.slot}` : ''}`)
          return
        }
        case 'move': {
          const hit = target(edit, at)
          if (edit.parent && (edit.parent === hit.block.id || contains(hit.block, edit.parent))) {
            throw new EditRefused(`${at}: a block can't go inside itself.`)
          }
          if (edit.after === hit.block.id) throw new EditRefused(`${at}: a block can't go after itself.`)
          hit.list.splice(hit.index, 1)
          const list = listFor(edit, at)
          list.splice(indexAfter(list, edit.after, at), 0, hit.block)
          changes.push(`Moved ${hit.block.type} ${hit.block.id}`)
          return
        }
        default:
          throw new EditRefused(`${at}: "op" must be update, insert, remove or move.`)
      }
    })
  } catch (err) {
    if (err instanceof EditRefused) return { problem: err.message }
    throw err
  }
  return { blocks: root, changes }
}

/** One block as get_canvas_page shows it: long text cut, children nested. */
export interface AgentPageOutlineBlock {
  id: string
  type: string
  props: Record<string, unknown>
  children?: Record<string, AgentPageOutlineBlock[]>
}

const MAX_SHOWN_CHARS = 2000

/** The page for an agent to read before editing: every block's id, type and settings. */
export function agentPageOutline(blocks: unknown): AgentPageOutlineBlock[] {
  if (!Array.isArray(blocks)) return []
  return (blocks as CanvasBlockData[])
    .filter(b => b && typeof b === 'object' && typeof b.id === 'string')
    .map(b => ({
      id: b.id,
      type: b.type,
      props: Object.fromEntries(Object.entries(b.props ?? {}).map(([k, v]) => [k, typeof v === 'string' && v.length > MAX_SHOWN_CHARS ? `${v.slice(0, MAX_SHOWN_CHARS)}… (cut short: ${v.length} characters)` : v])),
      ...(b.children ? { children: Object.fromEntries(Object.entries(b.children).map(([slot, kids]) => [slot, agentPageOutline(kids)])) } : {}),
    }))
}
