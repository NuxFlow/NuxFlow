import { getFallbackEnv } from '../utils/cf-env'
import { useDb } from '../utils/db'
import { contentItems, sites } from '@nuxflow/db/schema'
import { and, eq, isNotNull, lte, ne, notInArray, or, sql } from 'drizzle-orm'
import { indexablePathsForItems, submitToIndexNow } from '../utils/indexnow'
import { bumpCacheVersionInKv } from '../utils/cache-version'
import { createSystemEvent } from '../utils/system-event'
import { dispatchContentHook } from '../utils/plugin-hooks'
import { pushContentPublished } from '../utils/push-content'
import { archiveReplacedTranslations } from '../utils/content-queries'
import { deleteContentEmbedding, upsertContentEmbedding } from '../utils/embeddings'
import { reindexContentItems } from '../utils/search'

/** What Nitro hands a Cloudflare cron task (`context.cloudflare`). */
export interface ScheduledCloudflareContext {
  env: unknown
  context: { waitUntil(promise: Promise<unknown>): void }
}

export const publishScheduled = async (cloudflare?: ScheduledCloudflareContext) => {
  const db = useDb()

  const where = and(
    eq(contentItems.status, 'scheduled'),
    // Dates are compared as text, and scheduled_at holds ISO 8601 ("…T09:00:00.000Z") where
    // datetime('now') gives "… 09:00:00". Compared directly, the "T" sorts after the space,
    // so nothing published until the next UTC day. The first test keeps the partial index
    // in use; the second is the exact one, whichever way the stored date is written.
    lte(contentItems.scheduledAt, sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`),
    sql`datetime(${contentItems.scheduledAt}) <= datetime('now')`,
    // A suspended site is closed by the operator — nothing on it changes until it's
    // reactivated, at which point anything overdue publishes on the next tick. A site being
    // moved between pools (utils/site-move.ts) waits too, so a post goes out once, from
    // its new home.
    notInArray(contentItems.siteId, db.select({ id: sites.id }).from(sites).where(or(eq(sites.status, 'suspended'), isNotNull(sites.moveState)))),
  )

  const due = await db.query.contentItems.findMany({
    where,
    columns: { id: true, siteId: true, slug: true, title: true, excerpt: true, seoDescription: true, locale: true, sourceItemId: true, typeId: true, metaRobots: true, canonicalUrl: true, visibility: true },
    limit: 50,
  })

  if (due.length > 0) {
    await db.update(contentItems)
      .set({
        status: 'published',
        publishedAt: sql`(datetime('now'))`,
        previewToken: null,
        previewTokenExpiresAt: null,
        // An editor tab still open on the item holds the old version, so its next autosave
        // (which would send status 'scheduled' back) is refused instead of unpublishing it.
        version: sql`${contentItems.version} + 1`,
      })
      // Same predicate as the select (not an id list — D1 caps a statement at 100 bound
      // parameters). An item that became due in between is published too, just without
      // an IndexNow ping; the sitemap still covers it.
      .where(where)

    // A scheduled translation retires the live one in its language, as publishing by hand
    // does. One call per language: two due at once for the same one leave the last standing
    // (calling it for both would have each archive the other).
    const byLanguage = new Map(due.filter(i => i.sourceItemId).map(i => [`${i.siteId}:${i.sourceItemId}:${i.locale}`, i]))
    for (const item of byLanguage.values()) {
      await archiveReplacedTranslations(db, item.siteId, item)
    }

    // Newly published items belong in their site's blog index, feeds, sitemaps and term
    // archives — start a new cache version per affected site so those show them within
    // about a minute, not after the cache's hour-long lifetime. Tasks run without a
    // request, so the KV binding comes from the env Nitro sets on globalThis.
    const kv = getFallbackEnv()?.PLUGIN_KV ?? null
    for (const siteId of new Set(due.map(item => item.siteId))) {
      await bumpCacheVersionInKv(kv, siteId)
    }

    // The update above ran the search_index trigger, which indexes the excerpt only — put
    // the full body back so scheduled posts are searchable by their text.
    for (const siteId of new Set(due.map(item => item.siteId))) {
      await reindexContentItems(db, siteId, due.filter(i => i.siteId === siteId).map(i => i.id))
        .catch(err => console.error(`[publish-scheduled] Search index update failed for site ${siteId}:`, err))
    }

    // IndexNow for sites that opted in — grouped per site since each has its own key and
    // host. Best-effort: a failed ping never fails the publish.
    const bySite = new Map<string, typeof due>()
    for (const item of due) {
      if (item.visibility !== 'public') continue
      bySite.set(item.siteId, [...(bySite.get(item.siteId) ?? []), item])
    }
    for (const [siteId, items] of bySite) {
      try {
        await submitToIndexNow(db, siteId, await indexablePathsForItems(db, siteId, items))
      } catch (err) {
        console.error(`[publish-scheduled] IndexNow notification failed for site ${siteId}:`, err)
      }
      const env = cloudflare?.env ?? getFallbackEnv()
      const event = createSystemEvent({ env, ctx: cloudflare?.context, siteId })
      const publishedAt = new Date().toISOString()
      for (const item of items) {
        const before = { status: 'scheduled', visibility: item.visibility }
        const after = { status: 'published', visibility: item.visibility }
        // Plugins granted `hook:content.published`. Needs the Worker's env and context (the
        // plugin is spawned through LOADER and handed ctx.exports stubs), which only the
        // Cloudflare cron path provides.
        if (cloudflare) {
          await dispatchContentHook(event, siteId, before, after, { ...item, publishedAt })
            .catch(err => console.error(`[publish-scheduled] Plugin hook failed for ${item.id}:`, err))
        }
        // The "New content published" push (Settings → Push) — scheduled posts never sent it.
        await pushContentPublished(event, siteId, before, after, item)
          .catch(err => console.error(`[publish-scheduled] Push broadcast failed for ${item.id}:`, err))
        // Saving it as scheduled removed its semantic-search vector; add it back now it's live.
        await upsertContentEmbedding(event, {
          contentItemId: item.id, siteId, title: item.title, excerpt: item.excerpt,
          seoDescription: item.seoDescription, status: 'published', visibility: item.visibility,
        })
      }
    }
  }

  const unpublished = await takeDownExpired(cloudflare)
  return { published: due.length, unpublished }
}

/**
 * "Take down on" (content-editor audit F6): a published item whose `unpublish_at` has passed
 * is archived — off the site, out of search, feeds and sitemaps — with the same follow-up as
 * unpublishing by hand: cache, IndexNow, the `content.unpublished` hook and its search vector.
 * The date is cleared, so republishing it later doesn't take it straight down again.
 */
async function takeDownExpired(cloudflare?: ScheduledCloudflareContext): Promise<number> {
  const db = useDb()
  const where = and(
    isNotNull(contentItems.unpublishAt),
    eq(contentItems.status, 'published'),
    // Same text-date care as above: the first test uses the partial index, the second is exact.
    lte(contentItems.unpublishAt, sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`),
    sql`datetime(${contentItems.unpublishAt}) <= datetime('now')`,
    // Never the homepage (the write rules refuse a date on it; this is the backstop).
    ne(contentItems.slug, 'home'),
    notInArray(contentItems.siteId, db.select({ id: sites.id }).from(sites).where(or(eq(sites.status, 'suspended'), isNotNull(sites.moveState)))),
  )
  const due = await db.query.contentItems.findMany({
    where,
    columns: { id: true, siteId: true, slug: true, title: true, locale: true, sourceItemId: true, typeId: true, metaRobots: true, visibility: true, publishedAt: true },
    limit: 50,
  })
  if (!due.length) return 0

  await db.update(contentItems)
    .set({ status: 'archived', unpublishAt: null, version: sql`${contentItems.version} + 1` })
    .where(where)

  const kv = getFallbackEnv()?.PLUGIN_KV ?? null
  for (const siteId of new Set(due.map(item => item.siteId))) {
    await bumpCacheVersionInKv(kv, siteId)
  }

  const env = cloudflare?.env ?? getFallbackEnv()
  for (const siteId of new Set(due.map(item => item.siteId))) {
    const items = due.filter(i => i.siteId === siteId)
    const event = createSystemEvent({ env, ctx: cloudflare?.context, siteId })
    const visible = items.filter(i => i.visibility === 'public')
    // Search engines are told the address changed (it now answers 404), as on a manual unpublish.
    try {
      await submitToIndexNow(db, siteId, await indexablePathsForItems(db, siteId, visible))
    } catch (err) {
      console.error(`[publish-scheduled] IndexNow notification failed for site ${siteId}:`, err)
    }
    for (const item of items) {
      if (cloudflare) {
        await dispatchContentHook(event, siteId, { status: 'published', visibility: item.visibility }, { status: 'archived', visibility: item.visibility }, item)
          .catch(err => console.error(`[publish-scheduled] Plugin hook failed for ${item.id}:`, err))
      }
      await deleteContentEmbedding(event, item.id)
    }
  }
  return due.length
}
