import type { H3Event } from 'h3'
import { and, asc, eq, gt, inArray, or, sql } from 'drizzle-orm'
import { contentItems, contentRevisions, media, menus, siteSettings, themes, userSiteRoles, users } from '@nuxflow/db/schema'
import { useDb } from './db'
import { saveSetting } from './settings'
import { purgeAllPublicPages, purgeEdgeCache } from './edge-cache'

/**
 * Rewrites every stored reference to a media URL across a site's data (content, revisions,
 * menus, themes, settings, avatars) — used when a file is replaced and when the R2 public
 * URL changes.
 *
 * Memory: rows that reference a URL are found by id only, then loaded, rewritten and saved
 * ONE AT A TIME. Loading every referencing row at once once blew through the Worker's 128 MB
 * memory limit on a real site. Peak memory is roughly one row (≤ D1's 2 MB row cap) plus
 * its rewritten copy.
 *
 * Work budget: each call stops after a bounded number of D1 queries / seconds (WorkBudget),
 * comfortably under Cloudflare's 1,000-queries-per-invocation cap, and reports
 * `complete: false`. Rewritten rows no longer match, so calling again finishes the job.
 */

const ID_PAGE_SIZE = 50

/**
 * Caps how much work one request does. D1 binding calls count toward Cloudflare's
 * per-invocation limit (1,000 on paid plans), and a long request also delays the UI's
 * progress updates — so each request stops well short of either and hands back a cursor.
 */
export class WorkBudget {
  private queries = 0
  private readonly deadline: number
  constructor(private readonly maxQueries = 400, maxMillis = 20_000) {
    this.deadline = Date.now() + maxMillis
  }

  spend(queries = 1): void {
    this.queries += queries
  }

  get exhausted(): boolean {
    return this.queries >= this.maxQueries || Date.now() >= this.deadline
  }
}

/**
 * A short, distinctive slice of a (possibly very large) data: URI, used to find rows that
 * might contain it with a cheap `instr()` — binding the full multi-hundred-KB URI into
 * every lookup query would be wasteful. A candidate row is then confirmed with a full
 * string match in JS before anything is replaced.
 */
export function needleFor(uri: string): string {
  if (uri.length <= 160) return uri
  const middle = Math.floor(uri.length / 2)
  return uri.slice(middle, middle + 96)
}

function replaceAllLiteral(text: string, from: string, to: string): string {
  return text.split(from).join(to)
}

interface RewriteSummary {
  contentSlugs: string[]
  touchedSettings: boolean
}

interface RewriteResult {
  /** False when the budget ran out first — call again to finish (rewritten rows no longer match). */
  complete: boolean
  summary: RewriteSummary
}

/**
 * Walks every row matching a cheap id-only lookup, rewriting each one individually.
 * `findIds` must return ids in ascending order after `afterId`; `rewriteOne` loads a
 * single row, swaps the URI, and saves it.
 */
async function rewriteRowByRow(
  budget: WorkBudget,
  findIds: (afterId: string | null) => Promise<string[]>,
  rewriteOne: (id: string) => Promise<void>,
): Promise<boolean> {
  let after: string | null = null
  for (;;) {
    if (budget.exhausted) return false
    const ids = await findIds(after)
    budget.spend()
    if (ids.length === 0) return true
    for (const id of ids) {
      if (budget.exhausted) return false
      await rewriteOne(id)
      budget.spend(2)
      after = id
    }
    if (ids.length < ID_PAGE_SIZE) return true
  }
}

/**
 * Replaces every occurrence of `oldUri` with `newUrl` across the site's stored data:
 * content items (body, og image, settings), their revisions, menus, themes, site
 * settings, and the avatars of this site's users. Values are read and written as raw
 * text, so JSON columns keep their exact structure — and one row at a time (see the
 * module doc for why).
 */
export async function rewriteReferences(
  event: H3Event,
  siteId: string,
  oldUri: string,
  newUrl: string,
  budget: WorkBudget = new WorkBudget(),
): Promise<RewriteResult> {
  const db = useDb(event)
  const needle = needleFor(oldUri)
  const summary: RewriteSummary = { contentSlugs: [], touchedSettings: false }
  const swap = (value: string | null) => (value && value.includes(oldUri) ? replaceAllLiteral(value, oldUri, newUrl) : value)
  const done = (complete: boolean): RewriteResult => ({ complete, summary })

  // Content items — body, og:image, and per-item settings.
  const itemsDone = await rewriteRowByRow(
    budget,
    async after => (await db.select({ id: contentItems.id }).from(contentItems).where(and(
      eq(contentItems.siteId, siteId),
      after ? gt(contentItems.id, after) : undefined,
      or(
        sql`instr(${contentItems.content}, ${needle}) > 0`,
        sql`instr(${contentItems.ogImage}, ${needle}) > 0`,
        sql`instr(${contentItems.settings}, ${needle}) > 0`,
      ),
    )).orderBy(asc(contentItems.id)).limit(ID_PAGE_SIZE)).map(r => r.id),
    async (id) => {
      const [item] = await db.select({
        slug: contentItems.slug,
        status: contentItems.status,
        content: sql<string | null>`CAST(${contentItems.content} AS TEXT)`,
        ogImage: contentItems.ogImage,
        settings: sql<string | null>`CAST(${contentItems.settings} AS TEXT)`,
      }).from(contentItems).where(and(eq(contentItems.id, id), eq(contentItems.siteId, siteId)))
      if (!item) return
      const content = swap(item.content)
      const ogImage = swap(item.ogImage)
      const settings = swap(item.settings)
      if (content === item.content && ogImage === item.ogImage && settings === item.settings) return
      await db.update(contentItems).set({
        // Raw text bound as-is — these are JSON columns, and passing a parsed object back
        // would re-serialize it; the swap above only ever replaced one opaque string.
        ...(content !== item.content ? { content: sql`${content}` } : {}),
        ...(settings !== item.settings ? { settings: sql`${settings}` } : {}),
        ...(ogImage !== item.ogImage ? { ogImage } : {}),
        // An editor with this item open would otherwise autosave the old inline copy
        // straight back; a version bump makes an optimistic-locked save notice the change.
        version: sql`${contentItems.version} + 1`,
      }).where(and(eq(contentItems.id, id), eq(contentItems.siteId, siteId)))
      if (item.status === 'published') summary.contentSlugs.push(item.slug)
    },
  )
  if (!itemsDone) return done(false)

  // Revisions (history) — so restoring an old revision doesn't bring the inline copy back.
  const siteItemIds = db.select({ id: contentItems.id }).from(contentItems).where(eq(contentItems.siteId, siteId))
  const revisionsDone = await rewriteRowByRow(
    budget,
    async after => (await db.select({ id: contentRevisions.id }).from(contentRevisions).where(and(
      inArray(contentRevisions.itemId, siteItemIds),
      after ? gt(contentRevisions.id, after) : undefined,
      sql`instr(${contentRevisions.content}, ${needle}) > 0`,
    )).orderBy(asc(contentRevisions.id)).limit(ID_PAGE_SIZE)).map(r => r.id),
    async (id) => {
      const [rev] = await db.select({ content: sql<string | null>`CAST(${contentRevisions.content} AS TEXT)` })
        .from(contentRevisions).where(eq(contentRevisions.id, id))
      const content = rev ? swap(rev.content) : null
      if (rev && content !== rev.content) {
        await db.update(contentRevisions).set({ content: sql`${content}` }).where(eq(contentRevisions.id, id))
      }
    },
  )
  if (!revisionsDone) return done(false)

  // Menus and theme settings (plain JSON text, site-scoped).
  const menusDone = await rewriteRowByRow(
    budget,
    async after => (await db.select({ id: menus.id }).from(menus).where(and(
      eq(menus.siteId, siteId),
      after ? gt(menus.id, after) : undefined,
      sql`instr(${menus.items}, ${needle}) > 0`,
    )).orderBy(asc(menus.id)).limit(ID_PAGE_SIZE)).map(r => r.id),
    async (id) => {
      const [row] = await db.select({ items: sql<string>`CAST(${menus.items} AS TEXT)` }).from(menus).where(and(eq(menus.id, id), eq(menus.siteId, siteId)))
      const next = row ? swap(row.items) : null
      if (row && next !== row.items) await db.update(menus).set({ items: sql`${next}` }).where(and(eq(menus.id, id), eq(menus.siteId, siteId)))
    },
  )
  if (!menusDone) return done(false)

  const themesDone = await rewriteRowByRow(
    budget,
    async after => (await db.select({ id: themes.id }).from(themes).where(and(
      eq(themes.siteId, siteId),
      after ? gt(themes.id, after) : undefined,
      sql`instr(${themes.settings}, ${needle}) > 0`,
    )).orderBy(asc(themes.id)).limit(ID_PAGE_SIZE)).map(r => r.id),
    async (id) => {
      const [row] = await db.select({ settings: sql<string | null>`CAST(${themes.settings} AS TEXT)` }).from(themes).where(and(eq(themes.id, id), eq(themes.siteId, siteId)))
      const next = row ? swap(row.settings) : null
      if (row && next !== row.settings) await db.update(themes).set({ settings: sql`${next}` }).where(and(eq(themes.id, id), eq(themes.siteId, siteId)))
    },
  )
  if (!themesDone) return done(false)

  // Site settings (logo, favicon, default share image, ...) — written back through
  // saveSetting() so its isolate/KV caches are invalidated like any other settings save.
  const settingsDone = await rewriteRowByRow(
    budget,
    async after => (await db.select({ id: siteSettings.id }).from(siteSettings).where(and(
      eq(siteSettings.siteId, siteId),
      after ? gt(siteSettings.id, after) : undefined,
      sql`instr(${siteSettings.value}, ${needle}) > 0`,
    )).orderBy(asc(siteSettings.id)).limit(ID_PAGE_SIZE)).map(r => r.id),
    async (id) => {
      const [row] = await db.select({ key: siteSettings.key, value: sql<string | null>`CAST(${siteSettings.value} AS TEXT)` })
        .from(siteSettings).where(and(eq(siteSettings.id, id), eq(siteSettings.siteId, siteId)))
      if (!row) return
      const next = swap(row.value)
      if (next === row.value || next === null) return
      let parsed: unknown = next
      try {
        parsed = JSON.parse(next)
      } catch { /* stored as a bare string */ }
      await saveSetting(event, row.key, parsed)
      summary.touchedSettings = true
    },
  )
  if (!settingsDone) return done(false)

  // Avatars — only for accounts that belong to this site, and only an exact match.
  await db.update(users).set({ image: newUrl }).where(and(
    eq(users.image, oldUri),
    inArray(users.id, db.select({ id: userSiteRoles.userId }).from(userSiteRoles).where(eq(userSiteRoles.siteId, siteId))),
  ))
  budget.spend()

  return done(true)
}

async function purgeAfterRewrite(event: H3Event, siteId: string, summaries: RewriteSummary[]): Promise<void> {
  const anyContent = summaries.some(s => s.contentSlugs.length > 0)
  const anySettings = summaries.some(s => s.touchedSettings)
  if (anyContent || anySettings) {
    // Settings like the logo appear on every page, so any change purges every page.
    await purgeAllPublicPages(event, siteId).catch(() => {})
  }
  if (anySettings) await purgeEdgeCache(event, ['/api/public/site']).catch(() => {})
}

export function normalizeR2BaseUrl(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '')
  return trimmed || '/_nuxflow/media'
}

/**
 * Rewrites stored R2 media URLs across the `media` table and every site reference
 * (content items, revisions, menus, themes, site settings, user avatars) when a site
 * changes `media.r2_public_url` (for example from `/_nuxflow/media` to a custom domain
 * or between two custom R2 domains).
 */
export async function rewriteR2PublicUrl(
  event: H3Event,
  siteId: string,
  oldPublicUrl: string | null | undefined,
  newPublicUrl: string | null | undefined,
): Promise<{ updatedMedia: number; updatedPages: number; complete: boolean }> {
  const oldBase = normalizeR2BaseUrl(oldPublicUrl)
  const newBase = normalizeR2BaseUrl(newPublicUrl)
  if (oldBase === newBase) return { updatedMedia: 0, updatedPages: 0, complete: true }

  const db = useDb(event)
  const oldPrefix = `${oldBase}/${siteId}/`
  const newPrefix = `${newBase}/${siteId}/`

  // Update media table rows for this site's R2 files whose URL starts with oldPrefix.
  const r2Rows = await db.select({ id: media.id, url: media.url, storageKey: media.storageKey, variants: media.variants })
    .from(media)
    .where(and(
      eq(media.siteId, siteId),
      eq(media.storageProvider, 'r2'),
      sql`instr(${media.url}, ${oldPrefix}) = 1`,
    ))

  for (const row of r2Rows) {
    const nextUrl = `${newBase}/${row.storageKey}`
    let nextVariants = row.variants
    let variantsChanged = false
    if (row.variants && typeof row.variants === 'object') {
      const updated: Record<string, { key: string; url: string; size?: number }> = {}
      for (const [w, entry] of Object.entries(row.variants)) {
        if (entry?.key) {
          const vUrl = `${newBase}/${entry.key}`
          if (vUrl !== entry.url) variantsChanged = true
          updated[w] = { ...entry, url: vUrl }
        }
      }
      if (variantsChanged) nextVariants = updated
    }
    if (nextUrl !== row.url || variantsChanged) {
      await db.update(media)
        .set({ url: nextUrl, ...(variantsChanged ? { variants: nextVariants } : {}) })
        .where(and(eq(media.id, row.id), eq(media.siteId, siteId)))
    }
  }

  // Rewrite references across content, revisions, menus, themes, settings, and avatars.
  const rewritten = await rewriteReferences(event, siteId, oldPrefix, newPrefix)
  await purgeAfterRewrite(event, siteId, [rewritten.summary])

  return {
    updatedMedia: r2Rows.length,
    updatedPages: rewritten.summary.contentSlugs.length,
    complete: rewritten.complete,
  }
}
