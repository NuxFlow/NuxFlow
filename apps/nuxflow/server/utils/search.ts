import { and, eq, inArray, sql } from 'drizzle-orm'
import { contentItems } from '@nuxflow/db/schema'
import type { Db } from './db'
import { extractPlainText } from './tiptap-text'
import { IN_LIST_CHUNK } from './db-helpers'
import { chunk } from '../../shared/lib/array'

const MAX_SEARCH_BODY_CHARS = 20_000

const SKIP_PROP_KEYS = new Set([
  'id', 'type', 'url', 'href', 'src', 'image', 'imageUrl', 'backgroundImage', 'videoUrl',
  'poster', 'link', 'ctaUrl', 'buttonUrl', 'color', 'backgroundColor', 'textColor',
  'align', 'variant', 'size', 'layout', 'columns', 'gap', 'padding', 'margin',
  'class', 'className', 'style', 'icon', 'slug', 'formSlug', 'contentType', 'category',
  'taxonomy', 'currency', 'locale', 'aspectRatio', 'objectFit', 'focalX', 'focalY',
])

function stripHtmlTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
}

function isUrlOrToken(s: string): boolean {
  const t = s.trim()
  if (!t || t.length < 2) return true
  if (/^(?:https?:\/\/|mailto:|tel:|\/|#)/i.test(t)) return true
  if (/^#[0-9a-f]{3,8}$/i.test(t)) return true
  if (/^i-[a-z0-9-]+$/i.test(t)) return true
  return false
}

function collectCanvasValue(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (parsed && typeof parsed === 'object') {
          collectCanvasValue(parsed, out)
          return
        }
      } catch {
        // Not valid JSON — fall through to plain text/HTML extraction
      }
    }
    const plain = stripHtmlTags(value).replace(/\s+/g, ' ').trim()
    if (!isUrlOrToken(plain)) out.push(plain)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectCanvasValue(item, out)
    return
  }
  if (!value || typeof value !== 'object') return
  const obj = value as Record<string, unknown>
  if (obj.type === 'doc' && Array.isArray(obj.content)) {
    const txt = extractPlainText(obj)
    if (txt) out.push(txt)
    return
  }
  for (const [k, v] of Object.entries(obj)) {
    if (SKIP_PROP_KEYS.has(k) || k.endsWith('Id') || k.endsWith('Url') || k.endsWith('Color')) continue
    collectCanvasValue(v, out)
  }
}

function walkCanvasBlocks(blocks: unknown, out: string[]): void {
  if (!Array.isArray(blocks)) return
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue
    const block = b as { props?: Record<string, unknown>; children?: Record<string, unknown> }
    if (block.props) collectCanvasValue(block.props, out)
    if (block.children && typeof block.children === 'object') {
      for (const kids of Object.values(block.children)) walkCanvasBlocks(kids, out)
    }
  }
}

/**
 * Extracts searchable plain text from a content item's summary (excerpt / SEO description)
 * plus its full TipTap or Canvas body so FTS5 searches page text, not just summaries.
 */
export function extractContentSearchText(
  content: unknown,
  excerpt?: string | null,
  seoDescription?: string | null,
): string {
  const parts: string[] = []
  const summary = excerpt?.trim() || seoDescription?.trim() || ''
  if (summary) parts.push(summary)

  if (typeof content === 'string') {
    const plain = stripHtmlTags(content).replace(/\s+/g, ' ').trim()
    if (plain) parts.push(plain)
  }
  else if (content && typeof content === 'object') {
    const doc = content as Record<string, unknown>
    if (doc.type === 'doc') {
      const txt = extractPlainText(doc)
      if (txt) parts.push(txt)
    }
    else if (doc.type === 'canvas' || Array.isArray(doc.blocks)) {
      walkCanvasBlocks(doc.blocks, parts)
    }
  }

  return parts.join('\n').replace(/[ \t]+/g, ' ').trim().slice(0, MAX_SEARCH_BODY_CHARS)
}

/**
 * Updates the FTS5 `search_index` row for a content item with its full extracted body text.
 * Called after content create/update so full page text is searchable alongside the DB triggers.
 */
export interface SearchIndexItem {
  id: string
  siteId: string
  title: string
  content?: unknown
  excerpt?: string | null
  seoDescription?: string | null
  status: string
  visibility: string
}

export async function syncSearchIndex(db: Db, item: SearchIndexItem): Promise<void> {
  await writeSearchRows(db, [item.id], [item])
}

/**
 * Re-indexes items from what's stored, for write paths that don't have the full row at hand
 * (scheduled publishing, imports, seeding, bulk status changes). The SQLite triggers only
 * index the excerpt: any path that can leave an item published must call this or
 * syncSearchIndex(), or the page's body text isn't searchable.
 */
export async function reindexContentItems(db: Db, siteId: string, ids: readonly string[]): Promise<void> {
  for (const part of chunk([...new Set(ids)], IN_LIST_CHUNK)) {
    const rows = await db.select(SEARCH_ROW_COLUMNS)
      .from(contentItems)
      .where(and(eq(contentItems.siteId, siteId), inArray(contentItems.id, part)))
    await writeSearchRows(db, part, rows)
  }
}

/** The columns syncSearchIndex() needs, for selects that feed it. */
export const SEARCH_ROW_COLUMNS = {
  id: contentItems.id,
  siteId: contentItems.siteId,
  title: contentItems.title,
  content: contentItems.content,
  excerpt: contentItems.excerpt,
  seoDescription: contentItems.seoDescription,
  status: contentItems.status,
  visibility: contentItems.visibility,
}

/** Rows per multi-row INSERT: 4 bound parameters each, under D1's 100-parameter cap. */
const SEARCH_INSERT_CHUNK = 20

/**
 * Replaces the index rows of `ids` (at most IN_LIST_CHUNK) with `rows`, in one DELETE: the
 * index's content_item_id is UNINDEXED, so each DELETE scans the whole index — one per
 * batch rather than one per item.
 */
export async function writeSearchRows(db: Db, ids: readonly string[], rows: readonly SearchIndexItem[]): Promise<void> {
  if (!ids.length) return
  await db.run(sql`DELETE FROM search_index WHERE content_item_id IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)})`)
  const live = rows.filter(r => r.status === 'published' && r.visibility === 'public')
  for (const part of chunk(live, SEARCH_INSERT_CHUNK)) {
    const values = part.map(r => sql`(${r.id}, ${r.siteId}, ${r.title}, ${extractContentSearchText(r.content, r.excerpt, r.seoDescription)})`)
    await db.run(sql`INSERT INTO search_index (content_item_id, site_id, title, body) VALUES ${sql.join(values, sql`, `)}`)
  }
}

/**
 * Builds an FTS5 MATCH expression from free text: every run of letters/digits (any
 * script) becomes a quoted prefix term, and the terms are ANDed. Quoting keeps FTS5
 * syntax (AND, NEAR, *, quotes) typed by a visitor from ever reaching the parser.
 * Returns null when the text has no searchable characters.
 */
export function toFtsQuery(text: string): string | null {
  const terms = text.match(/[\p{L}\p{N}]+/gu)?.slice(0, 10)
  if (!terms?.length) return null
  return terms.map(t => `"${t}"*`).join(' ')
}

/**
 * The rows of a raw `db.run()` result. D1 returns `{ results }`; the libSQL driver the
 * integration tests use returns `{ rows }`.
 */
export function rawRows(result: unknown): Record<string, unknown>[] {
  const raw = result as { rows?: unknown[]; results?: unknown[] }
  return (raw.rows ?? raw.results ?? []) as Record<string, unknown>[]
}

export interface SearchIndexHit {
  contentItemId: string
  title: string
  /** FTS5 snippet with literal <mark>…</mark> around matches — never render it as HTML. */
  excerpt: string
  typeSlug?: string
  typeName?: string
  locale?: string | null
}

export interface SearchIndexOptions {
  limit: number
  offset?: number
  typeSlug?: string
  locale?: string
}

/**
 * Keyword search over a site's `search_index` (published, public items only), best match
 * first, with optional content-type and language filters plus total count for pagination.
 */
export async function searchIndexPaged(
  db: Db,
  siteId: string,
  text: string,
  opts: SearchIndexOptions,
): Promise<{ hits: SearchIndexHit[]; total: number }> {
  const match = toFtsQuery(text)
  if (!match) return { hits: [], total: 0 }
  const offset = opts.offset ?? 0
  const typeFilter = opts.typeSlug ? sql` AND ct.slug = ${opts.typeSlug}` : sql``
  const localeFilter = opts.locale ? sql` AND ci.locale = ${opts.locale}` : sql``

  const [rowsRes, countRes] = await Promise.all([
    db.run(sql`
      SELECT
        s.content_item_id,
        s.title,
        snippet(search_index, 3, '<mark>', '</mark>', '…', 20) AS excerpt,
        ct.slug AS type_slug,
        ct.name AS type_name,
        ci.locale AS locale
      FROM search_index s
      INNER JOIN content_items ci ON ci.id = s.content_item_id AND ci.site_id = s.site_id
      INNER JOIN content_types ct ON ct.id = ci.type_id
      WHERE search_index MATCH ${match}
        AND s.site_id = ${siteId}
        AND ci.status = 'published'
        AND ci.visibility = 'public'${typeFilter}${localeFilter}
      ORDER BY rank
      LIMIT ${opts.limit}
      OFFSET ${offset}
    `),
    db.run(sql`
      SELECT count(*) AS total
      FROM search_index s
      INNER JOIN content_items ci ON ci.id = s.content_item_id AND ci.site_id = s.site_id
      INNER JOIN content_types ct ON ct.id = ci.type_id
      WHERE search_index MATCH ${match}
        AND s.site_id = ${siteId}
        AND ci.status = 'published'
        AND ci.visibility = 'public'${typeFilter}${localeFilter}
    `),
  ])

  const hits = rawRows(rowsRes).map(r => ({
    contentItemId: String(r.content_item_id ?? ''),
    title: String(r.title ?? ''),
    excerpt: String(r.excerpt ?? ''),
    typeSlug: r.type_slug ? String(r.type_slug) : undefined,
    typeName: r.type_name ? String(r.type_name) : undefined,
    locale: r.locale != null ? String(r.locale) : null,
  }))
  const total = Number(rawRows(countRes)[0]?.total ?? 0)
  return { hits, total }
}

/**
 * Keyword search over a site's `search_index` (published, public items only — see
 * migrations/0000_initial_schema.sql), best match first. Returns [] when `text` has nothing
 * searchable.
 */
export async function searchIndex(db: Db, siteId: string, text: string, limit: number): Promise<SearchIndexHit[]> {
  const { hits } = await searchIndexPaged(db, siteId, text, { limit, offset: 0 })
  return hits
}
