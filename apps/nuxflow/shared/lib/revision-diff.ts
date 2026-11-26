import type { RevisionSnapshot } from './editor-types'

export interface DiffLine {
  type: 'same' | 'added' | 'removed'
  text: string
}

export interface CanvasBlockDiff {
  type: 'added' | 'removed' | 'changed' | 'reordered' | 'same'
  blockType: string
  label: string
  changedKeys?: string[]
}

export interface SnapshotFieldDiff {
  field: string
  label: string
  before: string
  after: string
}

/** True when a content JSON object is a Canvas document (`{ type: 'canvas', blocks: [...] }`). */
export function isCanvasContent(content: unknown): content is { type: 'canvas'; blocks: Array<Record<string, unknown>> } {
  return Boolean(
    content
    && typeof content === 'object'
    && (content as { type?: unknown }).type === 'canvas'
    && Array.isArray((content as { blocks?: unknown }).blocks),
  )
}

function collectTipTapText(node: unknown, out: string[]): void {
  if (!node || typeof node !== 'object') return
  const n = node as { type?: string; text?: string; attrs?: Record<string, unknown>; content?: unknown[] }
  if (n.type === 'text' && typeof n.text === 'string') {
    out.push(n.text)
    return
  }
  if (n.type === 'image') {
    const alt = typeof n.attrs?.alt === 'string' && n.attrs.alt.trim() ? ` (${n.attrs.alt.trim()})` : ''
    out.push(`[Image${alt}]`)
    return
  }
  if (n.type === 'video' || n.type === 'audio' || n.type === 'embed') {
    out.push(`[${n.type.charAt(0).toUpperCase()}${n.type.slice(1)}]`)
    return
  }
  if (Array.isArray(n.content)) {
    for (const child of n.content) collectTipTapText(child, out)
  }
}

/** Extracts readable paragraph/heading/block lines from TipTap JSON (or plain/HTML strings) for diffing. */
export function extractReadableLines(content: unknown): string[] {
  if (!content) return []
  if (typeof content === 'string') {
    return content
      .replace(/<[^>]+>/g, '\n')
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean)
  }
  if (typeof content !== 'object') return []
  const doc = content as { type?: string; content?: unknown[] }
  if (!Array.isArray(doc.content)) return []

  const lines: string[] = []
  for (const block of doc.content) {
    if (!block || typeof block !== 'object') continue
    const b = block as { type?: string; attrs?: Record<string, unknown>; content?: unknown[] }
    if (b.type === 'bulletList' || b.type === 'orderedList' || b.type === 'taskList') {
      for (const item of b.content ?? []) {
        const parts: string[] = []
        collectTipTapText(item, parts)
        const text = parts.join('').trim()
        if (text) lines.push(`• ${text}`)
      }
      continue
    }
    const parts: string[] = []
    collectTipTapText(b, parts)
    const text = parts.join('').trim()
    if (!text) continue
    if (b.type === 'heading') {
      const level = Number(b.attrs?.level) || 2
      lines.push(`${'#'.repeat(Math.min(6, Math.max(1, level)))} ${text}`)
    } else if (b.type === 'blockquote') {
      lines.push(`> ${text}`)
    } else {
      lines.push(text)
    }
  }
  return lines
}

/**
 * Bounded LCS line diff comparing `before` (the revision) against `after` (current).
 * Falls back cleanly on very large documents (> 400 lines) to avoid O(N*M) work.
 */
export function diffLines(before: string[], after: string[]): DiffLine[] {
  if (before.length === 0 && after.length === 0) return []
  if (before.length * after.length > 160_000) {
    return [
      ...before.map(text => ({ type: 'removed' as const, text })),
      ...after.map(text => ({ type: 'added' as const, text })),
    ]
  }

  const m = before.length
  const n = after.length
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array.from<number>({ length: n + 1 }).fill(0))

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (before[i] === after[j]) dp[i]![j] = dp[i + 1]![j + 1]! + 1
      else dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
    }
  }

  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (before[i] === after[j]) {
      out.push({ type: 'same', text: before[i]! })
      i++
      j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ type: 'removed', text: before[i]! })
      i++
    } else {
      out.push({ type: 'added', text: after[j]! })
      j++
    }
  }
  while (i < m) out.push({ type: 'removed', text: before[i++]! })
  while (j < n) out.push({ type: 'added', text: after[j++]! })
  return out
}

function humanBlockName(block: Record<string, unknown>): string {
  const rawType = String(block.type ?? 'block')
  const clean = rawType.replace(/^canvas-/, '').replace(/-/g, ' ')
  const titled = clean.charAt(0).toUpperCase() + clean.slice(1)
  const props = (block.props && typeof block.props === 'object') ? block.props as Record<string, unknown> : {}
  const hint = typeof props.heading === 'string' && props.heading.trim()
    ? props.heading.trim()
    : typeof props.title === 'string' && props.title.trim()
      ? props.title.trim()
      : ''
  return hint ? `${titled}: "${hint.slice(0, 48)}${hint.length > 48 ? '…' : ''}"` : titled
}

/** Human-readable block-by-block diff for Canvas documents (`before` = revision, `after` = current). */
export function diffCanvasBlocks(beforeContent: unknown, afterContent: unknown): CanvasBlockDiff[] {
  const beforeBlocks = isCanvasContent(beforeContent) ? beforeContent.blocks : []
  const afterBlocks = isCanvasContent(afterContent) ? afterContent.blocks : []

  const beforeById = new Map<string, { block: Record<string, unknown>; index: number }>()
  beforeBlocks.forEach((b, index) => {
    const key = typeof b.id === 'string' && b.id ? b.id : `idx-${index}`
    beforeById.set(key, { block: b, index })
  })

  const afterById = new Map<string, { block: Record<string, unknown>; index: number }>()
  afterBlocks.forEach((b, index) => {
    const key = typeof b.id === 'string' && b.id ? b.id : `idx-${index}`
    afterById.set(key, { block: b, index })
  })

  const diffs: CanvasBlockDiff[] = []

  // Blocks present in revision (`before`) that were removed in current (`after`)
  for (const [key, { block }] of beforeById) {
    if (!afterById.has(key)) {
      diffs.push({
        type: 'removed',
        blockType: String(block.type ?? 'block'),
        label: humanBlockName(block),
      })
    }
  }

  // Blocks present in current (`after`): added, changed, reordered, or unchanged
  for (const [key, { block: afterBlock, index: afterIdx }] of afterById) {
    const prev = beforeById.get(key)
    if (!prev) {
      diffs.push({
        type: 'added',
        blockType: String(afterBlock.type ?? 'block'),
        label: humanBlockName(afterBlock),
      })
      continue
    }

    const beforeProps = (prev.block.props && typeof prev.block.props === 'object') ? prev.block.props as Record<string, unknown> : {}
    const afterProps = (afterBlock.props && typeof afterBlock.props === 'object') ? afterBlock.props as Record<string, unknown> : {}
    const allKeys = new Set([...Object.keys(beforeProps), ...Object.keys(afterProps)])
    const changedKeys: string[] = []
    for (const k of allKeys) {
      if (JSON.stringify(beforeProps[k]) !== JSON.stringify(afterProps[k])) {
        changedKeys.push(k)
      }
    }
    const childrenChanged = JSON.stringify(prev.block.children ?? null) !== JSON.stringify(afterBlock.children ?? null)
    if (childrenChanged) changedKeys.push('nested blocks')

    if (changedKeys.length > 0) {
      diffs.push({
        type: 'changed',
        blockType: String(afterBlock.type ?? 'block'),
        label: humanBlockName(afterBlock),
        changedKeys,
      })
    } else if (prev.index !== afterIdx) {
      diffs.push({
        type: 'reordered',
        blockType: String(afterBlock.type ?? 'block'),
        label: humanBlockName(afterBlock),
      })
    } else {
      diffs.push({
        type: 'same',
        blockType: String(afterBlock.type ?? 'block'),
        label: humanBlockName(afterBlock),
      })
    }
  }

  return diffs
}

function formatMetaValue(val: unknown): string {
  if (val === null || val === undefined || val === '') return '—'
  if (typeof val === 'string') return val
  if (typeof val === 'number' || typeof val === 'boolean') return String(val)
  try {
    const s = JSON.stringify(val)
    return s.length > 140 ? `${s.slice(0, 140)}…` : s
  } catch {
    return String(val)
  }
}

const META_FIELDS: Array<{ key: keyof RevisionSnapshot; label: string }> = [
  { key: 'excerpt', label: 'Excerpt' },
  { key: 'seoTitle', label: 'SEO title' },
  { key: 'seoDescription', label: 'SEO description' },
  { key: 'ogImage', label: 'Featured / share image' },
  { key: 'canonicalUrl', label: 'Canonical URL' },
  { key: 'focusKeyword', label: 'Focus keyword' },
  { key: 'metaRobots', label: 'Search robots' },
]

/** Returns only the metadata, SEO, custom fields, settings, and tag differences between revision and current. */
export function diffSnapshots(
  before: RevisionSnapshot | null | undefined,
  after: RevisionSnapshot | null | undefined,
  beforeTerms: string[] = [],
  afterTerms: string[] = [],
): SnapshotFieldDiff[] {
  if (!before) return []
  const diffs: SnapshotFieldDiff[] = []
  const cur = after ?? {}

  for (const { key, label } of META_FIELDS) {
    const a = formatMetaValue(before[key])
    const b = formatMetaValue(cur[key])
    if (a !== b) diffs.push({ field: key, label, before: a, after: b })
  }

  // Settings (ignore passwordHash if present)
  const cleanSettings = (s: Record<string, unknown> | null | undefined) => {
    if (!s) return null
    const { passwordHash: _ignored, ...rest } = s
    return Object.keys(rest).length ? rest : null
  }
  const sBefore = cleanSettings(before.settings)
  const sAfter = cleanSettings(cur.settings)
  if (JSON.stringify(sBefore) !== JSON.stringify(sAfter)) {
    diffs.push({
      field: 'settings',
      label: 'Page settings',
      before: formatMetaValue(sBefore),
      after: formatMetaValue(sAfter),
    })
  }

  // Custom fields
  if (JSON.stringify(before.fields ?? null) !== JSON.stringify(cur.fields ?? null)) {
    diffs.push({
      field: 'fields',
      label: 'Custom fields',
      before: formatMetaValue(before.fields),
      after: formatMetaValue(cur.fields),
    })
  }

  // Taxonomy terms
  const tBefore = [...beforeTerms].sort().join(', ') || '—'
  const tAfter = [...afterTerms].sort().join(', ') || '—'
  if (tBefore !== tAfter) {
    diffs.push({ field: 'terms', label: 'Tags & categories', before: tBefore, after: tAfter })
  }

  return diffs
}
