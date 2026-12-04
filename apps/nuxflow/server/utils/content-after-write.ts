import type { H3Event } from 'h3'
import type { contentItems } from '@nuxflow/db/schema'
import type { Db } from './db'
import { archiveReplacedTranslations } from './content-queries'
import { upsertContentEmbedding, deleteContentEmbedding } from './embeddings'
import { syncSearchIndex } from './search'
import { purgeContentCache } from './edge-cache'
import { waitUntil } from './cf-env'
import { itemPublicPath } from './public-page'
import { contentUrlMoves, notifyIndexNow, redirectContentMoves } from './content-url-moves'
import { queueContentHook } from './plugin-hooks'
import { queueContentPublishedPush } from './push-content'
import { makePageVideosPrivate } from './stream'
import { notifyReviewChange } from './review-notify'
import { getContentTermIds, getTermRefsWithAncestors } from './taxonomy'

export type ContentRow = typeof contentItems.$inferSelect

export interface AfterContentWriteOptions {
  /** Who made the change (review notifications skip telling them about their own change). */
  actorUserId: string | null
  /**
   * Every term the item had or now has, whose archives may list it differently. Defaults to
   * its terms as stored now; a delete must read them beforehand (the cascade removes them).
   */
  termIds?: string[]
  /** An author's save only makes their own uploads private (see makePageVideosPrivate). */
  videosOnlyUploadedBy?: string
}

const SEARCH_FIELDS = ['title', 'content', 'excerpt', 'seoDescription', 'status', 'visibility'] as const
const EMBEDDING_FIELDS = ['title', 'excerpt', 'seoDescription', 'status', 'visibility'] as const
const VIDEO_FIELDS = ['content', 'visibility'] as const

function changed(before: ContentRow | null, after: ContentRow, fields: readonly (keyof ContentRow)[]): boolean {
  if (!before) return true
  return fields.some(f => JSON.stringify(before[f]) !== JSON.stringify(after[f]))
}

/**
 * Everything that follows a content item being created, changed or deleted — shared by the
 * REST content routes and the MCP tools so a new follow-up is added once:
 * retiring a replaced translation, 301s for moved URLs, the edge-cache purge (the item's
 * URLs and its term archives), IndexNow, keyword search (full body), the semantic-search
 * vector, private library videos on gated pages, review notifications, plugin hooks and the
 * "New content published" push.
 *
 * `before` is the stored row before the write (null for a create), `after` the row as it is
 * now (null for a delete) — read back after the write, so server-set columns are right.
 */
export async function afterContentWrite(
  event: H3Event,
  db: Db,
  siteId: string,
  before: ContentRow | null,
  after: ContentRow | null,
  opts: AfterContentWriteOptions,
): Promise<void> {
  // Before the purge below, which then covers the archived translation too.
  if (after?.status === 'published') await archiveReplacedTranslations(db, siteId, after)
  const rows = [before, after].filter((r): r is ContentRow => r !== null)
  if (!rows.length) return
  const itemId = rows[0]!.id
  const [paths, termRefs] = await Promise.all([
    Promise.all(rows.map(r => itemPublicPath(db, siteId, r))),
    (opts.termIds ? Promise.resolve(opts.termIds) : getContentTermIds(db, itemId)).then(ids => getTermRefsWithAncestors(db, siteId, [...new Set(ids)])),
  ])
  // A slug (or language/original) change 301s the old URLs, translations' included.
  const urls = before && after ? await contentUrlMoves(db, siteId, before, after) : null
  // Not into the Trash: a trashed item's address is only a placeholder (content-trash.ts).
  if (urls && after?.status !== 'trashed') await redirectContentMoves(db, siteId, before!.status === 'published', urls.moves)
  await purgeContentCache(event, {
    published: rows.some(r => r.status === 'published'),
    slugs: [...new Set(rows.map(r => r.slug))],
    taxonomyTerms: termRefs,
    extraPaths: [...paths, ...(urls?.moves ?? []).flatMap(m => [m.from, m.to])],
  })
  notifyIndexNow(event, db, siteId, before, after, { oldPath: paths[0], newPath: after ? paths.at(-1) : undefined, moves: urls?.moves })

  if (after) {
    // Keyword search indexes the full body (the SQL triggers only see title + excerpt).
    if (changed(before, after, SEARCH_FIELDS)) {
      await syncSearchIndex(db, {
        id: after.id,
        siteId,
        title: after.title,
        content: after.content,
        excerpt: after.excerpt,
        seoDescription: after.seoDescription,
        status: after.status,
        visibility: after.visibility,
      })
    }
    // Each one is a Workers AI call plus a Vectorize write, and most autosaves only touch
    // the body, which the vector doesn't use.
    if (changed(before, after, EMBEDDING_FIELDS)) {
      waitUntil(event, upsertContentEmbedding(event, {
        contentItemId: after.id,
        siteId,
        title: after.title,
        excerpt: after.excerpt,
        seoDescription: after.seoDescription,
        status: after.status,
        visibility: after.visibility,
      }))
    }
    // A password or members-only page makes its library videos private (signed links only),
    // or a forwarded video address would get round the page's gate.
    if (changed(before, after, VIDEO_FIELDS)) {
      await makePageVideosPrivate(
        event,
        siteId,
        { content: after.content, visibility: after.visibility },
        opts.videosOnlyUploadedBy ? { onlyUploadedBy: opts.videosOnlyUploadedBy } : undefined,
      )
    }
  }
  else {
    waitUntil(event, deleteContentEmbedding(event, itemId))
  }

  const item = after ?? before!
  // Sent for review, or out of review by an editor: the people waiting on it hear.
  if (before && after) waitUntil(event, notifyReviewChange(event, siteId, before, after, opts.actorUserId))
  // Plugins granted content hooks hear about public items going live, changing, or leaving.
  queueContentHook(event, siteId, before, after, item)
  queueContentPublishedPush(event, siteId, before, after, item)
}
