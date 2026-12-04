/**
 * Working copies of published items (MYSTUFF/plan/21-live-page-drafts.md).
 *
 * While someone edits a live page, the editor saves with `target: 'draft'`: the request
 * body is kept in `content_drafts` and nothing about the live page changes — no cache
 * purge, search, emails or hooks. "Update" (`applyDraft: true`) runs the normal save with
 * the working copy underneath the request, so everything a save does happens once, then
 * the working copy goes. Other writers (API keys, MCP, bulk actions, scheduled publishing)
 * still write the live row; the editor finds out through the live version check.
 */
import { and, eq, getTableColumns, sql } from 'drizzle-orm'
import { contentDrafts, contentItems, users } from '@nuxflow/db/schema'
import type { Db } from './db'

/** Request fields that steer a save rather than describe the page; never kept in a draft. */
const CONTROL_KEYS = new Set([
  'expectedVersion', 'expectedDraftVersion', 'saveMode', 'target', 'applyDraft', 'discardDraft',
  // The live status only changes through a live save.
  'status',
  // A typed page password is never stored anywhere in plain text; it's sent with Update.
  'pagePassword',
])

/** The page fields of a PATCH body, as stored in a draft. */
export function draftDataFromBody(body: Record<string, unknown>): Record<string, unknown> {
  const data: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(body)) {
    if (!CONTROL_KEYS.has(key) && value !== undefined) data[key] = value
  }
  return data
}

export async function getContentDraft(db: Db, siteId: string, itemId: string) {
  const row = await db.query.contentDrafts.findFirst({
    where: and(eq(contentDrafts.itemId, itemId), eq(contentDrafts.siteId, siteId)),
  })
  return row ?? null
}

/** The draft as the editor sees it: its fields plus who saved it last and when. */
export async function getContentDraftForEditor(db: Db, siteId: string, itemId: string) {
  const [row] = await db.select({
    data: contentDrafts.data,
    version: contentDrafts.version,
    baseVersion: contentDrafts.baseVersion,
    updatedAt: contentDrafts.updatedAt,
    authorId: contentDrafts.authorId,
    authorName: users.name,
  })
    .from(contentDrafts)
    .leftJoin(users, eq(users.id, contentDrafts.authorId))
    .where(and(eq(contentDrafts.itemId, itemId), eq(contentDrafts.siteId, siteId)))
    .limit(1)
  return row ?? null
}

export type SaveDraftResult =
  | { ok: true, version: number, updatedAt: string, created: boolean }
  | { ok: false, currentVersion: number }

/**
 * Creates or replaces an item's working copy. `expectedDraftVersion` (the draft version
 * the editor last saw) stops two tabs overwriting each other; with none, the save wins.
 * A kept AI suggestion (`aiAssist`) stays on the draft until Update records it, even when
 * later saves don't repeat it.
 */
export async function saveContentDraft(db: Db, opts: {
  siteId: string
  itemId: string
  authorId: string
  data: Record<string, unknown>
  liveVersion: number
  expectedDraftVersion?: number
}): Promise<SaveDraftResult> {
  const current = await getContentDraft(db, opts.siteId, opts.itemId)
  if (current && opts.expectedDraftVersion !== undefined && current.version !== opts.expectedDraftVersion) {
    return { ok: false, currentVersion: current.version }
  }
  const data = { ...opts.data }
  if (data.aiAssist === undefined && current?.data.aiAssist !== undefined) data.aiAssist = current.data.aiAssist

  if (!current) {
    const [row] = await db.insert(contentDrafts).values({
      itemId: opts.itemId,
      siteId: opts.siteId,
      authorId: opts.authorId,
      data,
      baseVersion: opts.liveVersion,
    })
      .onConflictDoNothing()
      .returning({ version: contentDrafts.version, updatedAt: contentDrafts.updatedAt })
    // Another request created it a moment ago: that one wins, this one is a conflict.
    if (!row) {
      const other = await getContentDraft(db, opts.siteId, opts.itemId)
      return { ok: false, currentVersion: other?.version ?? 1 }
    }
    return { ok: true, version: row.version, updatedAt: row.updatedAt, created: true }
  }

  // Conditional on the version just read, so a save landing in between isn't overwritten.
  const [row] = await db.update(contentDrafts)
    .set({
      data,
      authorId: opts.authorId,
      version: sql`${contentDrafts.version} + 1`,
      updatedAt: sql`(datetime('now'))`,
    })
    .where(and(
      eq(contentDrafts.itemId, opts.itemId),
      eq(contentDrafts.siteId, opts.siteId),
      eq(contentDrafts.version, current.version),
    ))
    .returning({ version: contentDrafts.version, updatedAt: contentDrafts.updatedAt })
  if (!row) return { ok: false, currentVersion: current.version + 1 }
  return { ok: true, version: row.version, updatedAt: row.updatedAt, created: false }
}

export function deleteContentDraftStatement(db: Db, siteId: string, itemId: string) {
  return db.delete(contentDrafts)
    .where(and(eq(contentDrafts.itemId, itemId), eq(contentDrafts.siteId, siteId)))
}

const ITEM_COLUMNS = new Set(Object.keys(getTableColumns(contentItems)))
// Never taken from a working copy: who/what/where the row is, and what only the server sets.
const NEVER_FROM_DRAFT = new Set(['id', 'siteId', 'typeId', 'status', 'version', 'visibility', 'previewToken', 'previewTokenExpiresAt', 'createdAt', 'updatedAt'])

/**
 * A live item as its working copy would make it, for the preview link. Only the item's own
 * columns are taken (tags and product options show as live); the page password's hash and
 * the gating it implies stay the live page's.
 */
export function itemWithDraft<T extends { settings?: unknown }>(item: T, data: Record<string, unknown>): T {
  const merged: Record<string, unknown> = { ...item }
  for (const [key, value] of Object.entries(data)) {
    if (!ITEM_COLUMNS.has(key) || NEVER_FROM_DRAFT.has(key)) continue
    merged[key] = value
  }
  if (data.settings !== undefined) {
    const liveSettings = (item.settings ?? {}) as Record<string, unknown>
    const draftSettings = { ...(data.settings as Record<string, unknown> | null ?? {}) }
    if (typeof liveSettings.passwordHash === 'string') draftSettings.passwordHash = liveSettings.passwordHash
    merged.settings = draftSettings
  }
  return merged as T
}
