import { z } from 'zod'
import { redirects } from '@nuxflow/db/schema'
import { and, eq, inArray } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { ulid } from 'ulid'
import type { Db } from './db'
import { chunk } from '../../shared/lib/array'
import { clearRedirectCache, normalizeRedirectPath } from './redirect-cache'

export const REDIRECT_STATUS_CODES = [301, 302, 307, 308, 410] as const

/**
 * Validation shared by create, edit, and import. `to` may be a site path (`/new`) or an
 * absolute http(s) URL; a 410 (Gone) rule has no target.
 */
export const redirectRuleSchema = z.object({
  from: z.string().trim().min(1).max(2048).startsWith('/'),
  to: z.string().trim().max(2048).default(''),
  statusCode: z.union([z.literal(301), z.literal(302), z.literal(307), z.literal(308), z.literal(410)]).default(301),
}).superRefine((rule, ctx) => {
  if (rule.statusCode === 410) return
  if (!rule.to) {
    ctx.addIssue({ code: 'custom', path: ['to'], message: 'A destination is required (or use 410 Gone)' })
    return
  }
  if (rule.to.startsWith('//') || rule.to.startsWith('/\\')) {
    // Browsers read //host (and /\host) as another site, not a path on this one.
    ctx.addIssue({ code: 'custom', path: ['to'], message: 'Destination must be a site path starting with a single / or an http(s) URL' })
    return
  }
  if (!rule.to.startsWith('/') && !/^https?:\/\//i.test(rule.to)) {
    ctx.addIssue({ code: 'custom', path: ['to'], message: 'Destination must be a site path starting with / or an http(s) URL' })
    return
  }
  if (rule.to.startsWith('/') && normalizeRedirectPath(rule.to) === normalizeRedirectPath(rule.from)) {
    ctx.addIssue({ code: 'custom', path: ['to'], message: 'A redirect cannot point to itself' })
  }
})

export type RedirectRule = z.infer<typeof redirectRuleSchema>

export interface SavedRedirect { id: string; from: string; to: string; statusCode: number; action: 'created' | 'updated' | 'unchanged' }

interface PlannedRow { id: string; from: string; to: string; statusCode: number; hitCount: number; lastUsedAt: string | null; createdAt: string; normFrom: string; normTo: string | null }

// D1 allows 100 bound parameters per statement: a redirects row binds 8, an id list 1 each.
const INSERT_ROWS_PER_STATEMENT = 12
const DELETE_IDS_PER_STATEMENT = 90

function sqliteNow(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19)
}

/**
 * Applies `rules` in order, by the rules saveRedirect() describes, against one read of the
 * site's redirects, and writes only what changed in one atomic batch of multi-row
 * statements. Saving rule by rule cost a full read plus a batch per rule, so a CSV import
 * of a few hundred lines hit D1's 1,000-queries-per-request cap and stopped half-way.
 * `removeFrom` first drops any rule whose source is one of those paths (used when a page
 * moves onto a path that had a rule of its own).
 */
export async function saveRedirects(
  db: Db,
  siteId: string,
  rules: RedirectRule[],
  opts: { overwrite: boolean; removeFrom?: string[] },
): Promise<SavedRedirect[]> {
  const loaded = await db.query.redirects.findMany({
    where: eq(redirects.siteId, siteId),
    columns: { id: true, from: true, to: true, statusCode: true, hitCount: true, lastUsedAt: true, createdAt: true },
  })
  const original = new Set(loaded.map(r => r.id))
  const rows = new Map<string, PlannedRow>(loaded.map(r => [r.id, {
    ...r,
    normFrom: normalizeRedirectPath(r.from),
    normTo: r.to.startsWith('/') ? normalizeRedirectPath(r.to) : null,
  }]))
  const deleted = new Set<string>()
  const touched = new Set<string>()
  const remove = (id: string) => {
    rows.delete(id)
    touched.delete(id)
    if (original.has(id)) deleted.add(id)
  }

  if (opts.removeFrom?.length) {
    const paths = new Set(opts.removeFrom.map(p => normalizeRedirectPath(p)))
    for (const r of [...rows.values()]) if (paths.has(r.normFrom)) remove(r.id)
  }

  const results: SavedRedirect[] = []
  for (const rule of rules) {
    const from = normalizeRedirectPath(rule.from)
    const to = rule.statusCode === 410 ? '' : rule.to
    const normTo = to.startsWith('/') ? normalizeRedirectPath(to) : null
    let existing: PlannedRow | undefined
    for (const r of rows.values()) {
      if (r.normFrom === from) { existing = r; break }
    }

    if (existing && !opts.overwrite) {
      results.push({ id: existing.id, from: existing.from, to: existing.to, statusCode: existing.statusCode, action: 'unchanged' })
      continue
    }

    let id: string
    let action: SavedRedirect['action']
    if (existing) {
      id = existing.id
      action = existing.to === to && existing.statusCode === rule.statusCode ? 'unchanged' : 'updated'
      if (existing.from !== from || action === 'updated') {
        Object.assign(existing, { from, to, statusCode: rule.statusCode, normFrom: from, normTo })
        touched.add(id)
      }
    } else {
      id = ulid()
      action = 'created'
      rows.set(id, { id, from, to, statusCode: rule.statusCode, hitCount: 0, lastUsedAt: null, createdAt: sqliteNow(), normFrom: from, normTo })
      touched.add(id)
    }

    if (normTo !== null && !from.includes('*') && !to.includes('*')) {
      // Flatten chains that now end at this rule's source (exact rules only).
      for (const r of [...rows.values()]) {
        if (r.id === id || r.normTo !== from || r.normFrom.includes('*')) continue
        if (r.normFrom === normTo) {
          // B→A while adding A→B: the old rule would loop; the newer intent wins.
          remove(r.id)
        } else {
          Object.assign(r, { to, normTo })
          touched.add(r.id)
        }
      }
    }
    results.push({ id, from, to, statusCode: rule.statusCode, action })
  }

  // Changed rows are deleted and written back whole (same id and created date), so every
  // write is a multi-row statement whatever the mix of new and edited rules.
  const rewrite = [...touched].map(id => rows.get(id)!)
  const deleteIds = [...deleted, ...rewrite.filter(r => original.has(r.id)).map(r => r.id)]
  const statements: BatchItem<'sqlite'>[] = []
  for (const ids of chunk(deleteIds, DELETE_IDS_PER_STATEMENT)) {
    statements.push(db.delete(redirects).where(and(eq(redirects.siteId, siteId), inArray(redirects.id, ids))))
  }
  for (const part of chunk(rewrite, INSERT_ROWS_PER_STATEMENT)) {
    statements.push(db.insert(redirects).values(part.map(r => ({
      id: r.id, siteId, from: r.from, to: r.to, statusCode: r.statusCode, hitCount: r.hitCount, lastUsedAt: r.lastUsedAt, createdAt: r.createdAt,
    }))))
  }
  if (statements.length) {
    await db.batch(statements as [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]])
    clearRedirectCache(siteId)
  }
  return results
}

/**
 * Creates or updates the rule for `from` (one rule per normalized path) and keeps the
 * table free of chains: any existing rule that pointed at this rule's `from` is repointed
 * straight to its new destination (A→B plus B→C becomes A→C, B→C — one hop for crawlers
 * instead of two), and an old rule going the other way (B→A while adding A→B) is removed,
 * since it would otherwise send visitors straight back out of the page they were sent to.
 */
export async function saveRedirect(db: Db, siteId: string, rule: RedirectRule, opts: { overwrite: boolean }): Promise<SavedRedirect> {
  const [saved] = await saveRedirects(db, siteId, [rule], opts)
  return saved!
}

/**
 * Called when a published item's URL changes (slug edit): 301 each old public path to its
 * new one, and drop any rule on the new path so the page is actually reachable there
 * (e.g. an item renamed back to a slug it used to have). One read and one batch however
 * many paths move (a taxonomy rename moves every term's archive).
 */
export async function redirectMovedPaths(db: Db, siteId: string, moves: { from: string; to: string }[]): Promise<void> {
  const real = moves.filter(m => m.from !== m.to && m.from !== '/')
  if (real.length === 0) return
  await saveRedirects(
    db,
    siteId,
    real.map(m => ({ from: m.from, to: m.to, statusCode: 301 as const })),
    { overwrite: true, removeFrom: real.map(m => m.to) },
  )
}

/**
 * Parses a CSV/TSV of `from,to[,status]` lines (a header row and blank/`#` lines are
 * skipped). Quoted fields are supported so destinations containing commas survive.
 */
export function parseRedirectCsv(text: string): { rules: { line: number; rule: unknown }[]; lineErrors: { line: number; message: string }[] } {
  const rules: { line: number; rule: unknown }[] = []
  const lineErrors: { line: number; message: string }[] = []
  const lines = text.split(/\r?\n/)

  lines.forEach((raw, idx) => {
    const line = raw.trim()
    if (!line || line.startsWith('#')) return
    const delimiter = line.includes('\t') ? '\t' : ','
    const cells: string[] = []
    let cur = ''
    let quoted = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!
      if (ch === '"') {
        if (quoted && line[i + 1] === '"') { cur += '"'; i++ } else quoted = !quoted
      } else if (ch === delimiter && !quoted) {
        cells.push(cur.trim()); cur = ''
      } else {
        cur += ch
      }
    }
    cells.push(cur.trim())

    const [from = '', to = '', status = ''] = cells
    if (idx === 0 && !from.startsWith('/')) return // header row
    const statusCode = status ? Number(status) : (to ? 301 : 410)
    if (status && !Number.isInteger(statusCode)) {
      lineErrors.push({ line: idx + 1, message: `Invalid status "${status}"` })
      return
    }
    rules.push({ line: idx + 1, rule: { from, to, statusCode } })
  })
  return { rules, lineErrors }
}
