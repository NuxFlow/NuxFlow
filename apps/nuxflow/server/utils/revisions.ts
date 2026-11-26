import { desc, eq, inArray, and } from 'drizzle-orm'
import { contentRevisions, taxonomyTerms, type RevisionKind, type RevisionSnapshot } from '@nuxflow/db/schema'
import type { Db } from './db'

/** Autosaves by the same author within this window coalesce instead of inserting a row every 10s. */
export const AUTOSAVE_COALESCE_MS = 10 * 60 * 1000

export interface SnapshotSourceItem {
  excerpt?: string | null
  seoTitle?: string | null
  seoDescription?: string | null
  ogImage?: string | null
  canonicalUrl?: string | null
  focusKeyword?: string | null
  metaRobots?: string | null
  settings?: Record<string, unknown> | null
  fields?: Record<string, unknown> | null
}

/**
 * Builds a clean `RevisionSnapshot` from a content item row and its taxonomy term IDs.
 * Strips `passwordHash` from `settings` so restoring an older revision never overwrites
 * a rotated page password hash.
 */
export function buildRevisionSnapshot(
  item: SnapshotSourceItem,
  termIds: string[],
): RevisionSnapshot {
  let cleanSettings: Record<string, unknown> | null = null
  if (item.settings && typeof item.settings === 'object') {
    const { passwordHash: _ignored, ...rest } = item.settings
    if (Object.keys(rest).length > 0) cleanSettings = rest
  }
  return {
    excerpt: item.excerpt ?? null,
    seoTitle: item.seoTitle ?? null,
    seoDescription: item.seoDescription ?? null,
    ogImage: item.ogImage ?? null,
    canonicalUrl: item.canonicalUrl ?? null,
    focusKeyword: item.focusKeyword ?? null,
    metaRobots: item.metaRobots ?? null,
    settings: cleanSettings,
    fields: item.fields && Object.keys(item.fields).length > 0 ? item.fields : null,
    termIds: [...termIds],
  }
}

/** Parses a SQLite `datetime('now')` (`YYYY-MM-DD HH:MM:SS`) or ISO timestamp into epoch ms. */
export function parseSqliteDateMs(raw: string | null | undefined): number {
  if (!raw) return 0
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : 0
}

/**
 * Decides whether a save should insert a new revision row and what `kind` / `summary` it gets.
 * - Status transitions (publishing, scheduling, unpublishing, archiving) always create a `'publish'` or `'milestone'` row.
 * - Manual saves (`saveMode !== 'autosave'`) always create a `'milestone'` row when anything snapshot-worthy changed.
 * - Autosaves (`saveMode === 'autosave'`) coalesce if the most recent revision for this item
 *   is already an `'autosave'` by the same author within `AUTOSAVE_COALESCE_MS` (10 minutes).
 */
export async function decideRevisionCapture(
  db: Db,
  opts: {
    itemId: string
    authorId: string
    saveMode: 'autosave' | 'manual'
    previousStatus: string
    nextStatus: string
    titleOrContentChanged: boolean
    metadataChanged: boolean
    nowMs?: number
  },
): Promise<{ capture: boolean; kind: RevisionKind; summary: string | null }> {
  const statusChanged = opts.nextStatus !== opts.previousStatus
  const isPublishTransition = statusChanged && (opts.nextStatus === 'published' || opts.previousStatus === 'published' || opts.nextStatus === 'scheduled')

  if (isPublishTransition) {
    const summary = opts.nextStatus === 'published'
      ? 'Before publishing'
      : opts.nextStatus === 'scheduled'
        ? 'Before scheduling'
        : `Before changing status to ${opts.nextStatus}`
    return { capture: true, kind: 'publish', summary }
  }

  if (opts.saveMode === 'manual') {
    if (!opts.titleOrContentChanged && !opts.metadataChanged && !statusChanged) {
      return { capture: false, kind: 'milestone', summary: null }
    }
    return { capture: true, kind: 'milestone', summary: null }
  }

  // Autosave: only snapshot when title/content actually changed, and coalesce within 10 minutes.
  if (!opts.titleOrContentChanged) {
    return { capture: false, kind: 'autosave', summary: null }
  }

  const latest = await db.query.contentRevisions.findFirst({
    where: eq(contentRevisions.itemId, opts.itemId),
    orderBy: [desc(contentRevisions.createdAt), desc(contentRevisions.id)],
    columns: { id: true, kind: true, authorId: true, createdAt: true },
  })

  const now = opts.nowMs ?? Date.now()
  if (
    latest
    && latest.kind === 'autosave'
    && latest.authorId === opts.authorId
    && now - parseSqliteDateMs(latest.createdAt) < AUTOSAVE_COALESCE_MS
  ) {
    return { capture: false, kind: 'autosave', summary: null }
  }

  return { capture: true, kind: 'autosave', summary: 'Autosave' }
}

/** Resolves human-readable term names for a list of term IDs on a site. */
export async function resolveTermNames(db: Db, siteId: string, termIds: string[] | undefined): Promise<string[]> {
  if (!termIds?.length) return []
  const unique = [...new Set(termIds)]
  const rows = await db.select({ id: taxonomyTerms.id, name: taxonomyTerms.name })
    .from(taxonomyTerms)
    .where(and(inArray(taxonomyTerms.id, unique)))
  const byId = new Map(rows.map(r => [r.id, r.name]))
  return unique.map(id => byId.get(id)).filter((n): n is string => Boolean(n))
}
