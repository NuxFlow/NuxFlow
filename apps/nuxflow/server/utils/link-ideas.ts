import { and, eq, inArray, sql } from 'drizzle-orm'
import { contentItems } from '@nuxflow/db/schema'
import type { Db } from './db'
import { notFound } from './response'
import { rawRows } from './search'
import { analyzeContentForAudit } from './seo-audit'
import { withPublicPaths } from './seo'
import type { LinkIdeaItem, LinkIdeasResponse } from '../../shared/lib/link-ideas-types'

/**
 * Internal-link ideas for the editor's SEO panel (SEO audit C8), from the keyword index
 * (search_index, published public pages only):
 * - **linkTo**: pages about this page's topic (its focus keyword, else its title) that it
 *   doesn't link to yet;
 * - **linkFrom**: pages that mention the topic as a phrase and don't link here yet — the
 *   place to add a link pointing at this page.
 * Same language only. Read-only: the person adds the links themselves.
 */

export type LinkIdea = LinkIdeaItem
export type LinkIdeas = LinkIdeasResponse

const SHOWN = 6
const CANDIDATES = 24
const MIN_WORD = 3
/** Words too common to say what a page is about. */
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'your', 'you', 'our', 'are', 'how', 'what', 'why', 'who', 'when', 'where', 'this', 'that',
  'from', 'into', 'about', 'can', 'will', 'all', 'new', 'not', 'but', 'its', 'has', 'have', 'was', 'were', 'they', 'them',
  'der', 'die', 'das', 'und', 'les', 'des', 'une', 'pour', 'los', 'las', 'del', 'con', 'para', 'een', 'het', 'van',
])
// Snippet markers that can't occur in page text, split into pieces below.
const OPEN = '\u0001'
const CLOSE = '\u0002'

/** The words a topic is searched by, at most 8. */
export function topicWords(topic: string): string[] {
  const words = topic.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  return [...new Set(words.filter(w => w.length >= MIN_WORD && !STOP_WORDS.has(w)))].slice(0, 8)
}

export function snippetPieces(raw: string): LinkIdea['snippet'] {
  const pieces: LinkIdea['snippet'] = []
  for (const part of raw.split(OPEN)) {
    const [marked, rest] = part.includes(CLOSE) ? part.split(CLOSE, 2) as [string, string] : [null, part]
    if (marked) pieces.push({ text: marked, mark: true })
    if (rest) pieces.push({ text: rest, mark: false })
  }
  return pieces
}

export async function findLinkIdeas(db: Db, siteId: string, itemId: string, topicText: string | undefined): Promise<LinkIdeas> {
  const item = await db.query.contentItems.findFirst({
    where: and(eq(contentItems.siteId, siteId), eq(contentItems.id, itemId)),
    columns: { id: true, title: true, slug: true, locale: true, sourceItemId: true, content: true, focusKeyword: true },
  })
  if (!item) throw notFound('Page not found')
  const topic = (topicText?.trim() || item.focusKeyword?.trim() || item.title).slice(0, 200)
  const words = topicWords(topic)
  if (!words.length) return { topic, linkTo: [], linkFrom: [] }

  const [self] = await withPublicPaths(db, siteId, [{ slug: item.slug, locale: item.locale, sourceItemId: item.sourceItemId }])
  const selfPath = self!.path.toLowerCase()
  const alreadyLinked = new Set(analyzeContentForAudit(item.content).internalLinks)
  // The page itself and its translations are never suggested.
  const family = (id: string, sourceId: string | null) => id === item.id || sourceId === item.id || (item.sourceItemId !== null && (id === item.sourceItemId || sourceId === item.sourceItemId))

  const anyWord = words.map(w => `"${w}"*`).join(' OR ')
  const phrase = `"${words.join(' ')}"`
  const [toHits, fromHits] = await Promise.all([
    searchSameLocale(db, siteId, item.locale, anyWord),
    searchSameLocale(db, siteId, item.locale, phrase),
  ])

  const toRows = toHits.filter(h => !family(h.id, h.sourceItemId))
  const toWithPaths = await withPublicPaths(db, siteId, toRows)
  const linkTo = toWithPaths
    .filter(r => !alreadyLinked.has(r.path.toLowerCase()))
    .slice(0, SHOWN)
    .map(r => ({ id: r.id, title: r.title, path: r.path, snippet: snippetPieces(r.snippet) }))

  // Pages that mention the topic but don't link here yet: read their content to check.
  const fromRows = fromHits.filter(h => !family(h.id, h.sourceItemId))
  const contents = fromRows.length
    ? await db.select({ id: contentItems.id, content: contentItems.content }).from(contentItems)
        .where(and(eq(contentItems.siteId, siteId), inArray(contentItems.id, fromRows.map(r => r.id))))
    : []
  const linksHere = new Set(contents.filter(c => analyzeContentForAudit(c.content).internalLinks.includes(selfPath)).map(c => c.id))
  const fromWithPaths = await withPublicPaths(db, siteId, fromRows.filter(r => !linksHere.has(r.id)))
  const linkFrom = fromWithPaths
    .slice(0, SHOWN)
    .map(r => ({ id: r.id, title: r.title, path: r.path, snippet: snippetPieces(r.snippet) }))

  return { topic, linkTo, linkFrom }
}

interface Hit { id: string; title: string; slug: string; locale: string | null; sourceItemId: string | null; snippet: string }

async function searchSameLocale(db: Db, siteId: string, locale: string, match: string): Promise<Hit[]> {
  const res = await db.run(sql`
    SELECT ci.id, ci.title, ci.slug, ci.locale, ci.source_item_id,
      snippet(search_index, 3, ${OPEN}, ${CLOSE}, '…', 16) AS snippet
    FROM search_index s
    INNER JOIN content_items ci ON ci.id = s.content_item_id AND ci.site_id = s.site_id
    WHERE search_index MATCH ${match}
      AND s.site_id = ${siteId}
      AND ci.status = 'published'
      AND ci.visibility = 'public'
      AND ci.locale = ${locale}
    ORDER BY rank
    LIMIT ${CANDIDATES}
  `)
  return rawRows(res).map(r => ({
    id: String(r.id),
    title: String(r.title ?? ''),
    slug: String(r.slug ?? ''),
    locale: r.locale != null ? String(r.locale) : null,
    sourceItemId: r.source_item_id ? String(r.source_item_id) : null,
    snippet: String(r.snippet ?? ''),
  }))
}
