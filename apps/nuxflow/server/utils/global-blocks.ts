import { and, eq, inArray } from 'drizzle-orm'
import { canvasTemplates } from '@nuxflow/db/schema'
import type { Db } from './db'

interface BlockLike {
  id?: string
  type?: string
  props?: Record<string, unknown>
  children?: Record<string, BlockLike[]>
}

function collectGlobalIds(blocks: unknown, out: Set<string>): void {
  if (!Array.isArray(blocks)) return
  for (const b of blocks as BlockLike[]) {
    if (!b || typeof b !== 'object') continue
    if (b.type === 'canvas-global' && typeof b.props?.templateId === 'string' && b.props.templateId) {
      out.add(b.props.templateId)
    }
    if (b.children && typeof b.children === 'object') {
      for (const slot of Object.values(b.children)) collectGlobalIds(slot, out)
    }
  }
}

function expandBlocks(
  blocks: unknown,
  byId: Map<string, BlockLike[]>,
  seen: Set<string>,
): BlockLike[] {
  if (!Array.isArray(blocks)) return []
  const out: BlockLike[] = []
  for (const b of blocks as BlockLike[]) {
    if (!b || typeof b !== 'object') continue
    if (b.type === 'canvas-global') {
      const tid = typeof b.props?.templateId === 'string' ? b.props.templateId : ''
      if (!tid || seen.has(tid) || !byId.has(tid)) continue
      const nextSeen = new Set(seen)
      nextSeen.add(tid)
      const expanded = expandBlocks(structuredClone(byId.get(tid)!), byId, nextSeen)
      out.push(...expanded)
      continue
    }
    if (b.children && typeof b.children === 'object') {
      const nextChildren: Record<string, BlockLike[]> = {}
      for (const [slot, list] of Object.entries(b.children)) {
        nextChildren[slot] = expandBlocks(list, byId, seen)
      }
      out.push({ ...b, children: nextChildren })
    } else {
      out.push(b)
    }
  }
  return out
}

/**
 * Replaces `canvas-global` blocks in a Canvas page with the live blocks from
 * `canvas_templates` (scoped to `siteId`, with cycle protection). Runs on public page
 * assembly before gallery EXIF and responsive image variant extraction so blocks inside
 * a global section get the exact same enrichment as regular blocks.
 */
export async function resolveGlobalBlocks<T>(db: Db, siteId: string, content: T): Promise<T> {
  const c = content as { type?: string; blocks?: unknown } | null
  if (!c || c.type !== 'canvas' || !Array.isArray(c.blocks)) return content

  const ids = new Set<string>()
  collectGlobalIds(c.blocks, ids)
  if (ids.size === 0) return content

  const rows = await db.select({ id: canvasTemplates.id, blocks: canvasTemplates.blocks })
    .from(canvasTemplates)
    .where(and(
      eq(canvasTemplates.siteId, siteId),
      eq(canvasTemplates.kind, 'global'),
      inArray(canvasTemplates.id, [...ids]),
    ))

  const byId = new Map<string, BlockLike[]>()
  for (const row of rows) {
    if (Array.isArray(row.blocks)) byId.set(row.id, row.blocks as BlockLike[])
  }

  return {
    ...(c as Record<string, unknown>),
    blocks: expandBlocks(c.blocks, byId, new Set()),
  } as T
}
