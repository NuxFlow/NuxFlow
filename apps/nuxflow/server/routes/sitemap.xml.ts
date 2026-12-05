import { defineEventHandler, setHeader } from 'h3'
import { z } from 'zod'
import { useRuntimeConfig } from 'nitropack/runtime'
import type { H3Event } from 'h3'
import { useReplicaDb } from '../utils/db'
import { contentItems, contentTypes, sites } from '@nuxflow/db/schema'
import { and, desc, eq, isNull } from 'drizzle-orm'
import type { Db } from '../utils/db'
import { withEdgeCache } from '../utils/edge-cache'
import { escXml } from '../utils/xml'
import { absoluteUrl } from '../utils/media-url'
import { getSeoSettings, siteBaseUrl, toIsoDateTime } from '../utils/seo'
import { alternateGroups, countSitemapOriginals, getIndexableEntries, getTaxonomyArchiveEntries, SITEMAP_LIMITS, type SitemapScope } from '../utils/sitemap-entries'
import { parseQuery } from '../utils/validate'
import { requireSiteId } from '../utils/site-context'
import { notFound } from '../utils/response'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Content-Type', 'application/xml; charset=utf-8')
  setHeader(event, 'Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400')

  const { part } = parseQuery(event, querySchema)
  return withEdgeCache(event, 3600, () => buildSitemap(event, part))
})

// ?part=N: one file of a split sitemap (see below).
const querySchema = z.object({ part: z.coerce.number().int().min(1).max(10_000).optional() })

// The sitemap protocol caps a single file at 50,000 URLs. A site with more than
// SITEMAP_LIMITS.itemsPerFile published originals gets a sitemap index here instead,
// pointing at /sitemap.xml?part=1…N (originals with their translations, so hreflang
// groups stay in one file) plus a last part for the blog index, taxonomy archives and
// translations whose original isn't public. Smaller sites keep the one file.
const SITEMAP_URL_CAP = 45_000

async function buildSitemap(event: H3Event, part: number | undefined) {
  // Anonymous, read-only, edge-cached — safe to read from a D1 read replica when one is
  // enabled (see the "D1 read replication" note on useReplicaDb in server/utils/db.ts).
  const db = useReplicaDb(event)
  const siteId = requireSiteId(event)

  const [site, seo] = await Promise.all([
    db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { domain: true } }),
    getSeoSettings(db, siteId),
  ])
  const rawBaseUrl = siteBaseUrl(seo, site?.domain, useRuntimeConfig().public.siteUrl as string)
  const loc = (path: string) => escXml(`${rawBaseUrl}${path}`)

  // Site-wide noindex (Admin → SEO): an empty sitemap, rather than a list of pages that each
  // say not to index them.
  if (seo.noindex) {
    return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
</urlset>`
  }

  const perFile = SITEMAP_LIMITS.itemsPerFile
  const originals = await countSitemapOriginals(db, siteId)
  const pages = Math.ceil(originals / perFile)
  const split = originals > perFile
  if (!split && part !== undefined) throw notFound('No such sitemap part')
  if (split && part === undefined) {
    // The index: one entry per file, the extras last.
    const parts = Array.from({ length: pages + 1 }, (_, i) => `  <sitemap>\n    <loc>${loc(`/sitemap.xml?part=${i + 1}`)}</loc>\n  </sitemap>`)
    return `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${parts.join('\n')}
</sitemapindex>`
  }
  if (split && part! > pages + 1) throw notFound('No such sitemap part')
  const extrasPart = split && part === pages + 1
  const scope: SitemapScope | undefined = !split ? undefined : extrasPart ? { kind: 'orphans' } : { kind: 'page', offset: (part! - 1) * perFile, limit: perFile }
  // In a split sitemap the taxonomy archives and the blog index go in the last part only.
  const withSiteWide = !split || extrasPart

  const [{ entries, truncated }, taxonomyEntries] = await Promise.all([
    getIndexableEntries(db, siteId, seo, SITEMAP_URL_CAP, { scope }),
    !withSiteWide || seo.noindexTaxonomies ? Promise.resolve([]) : getTaxonomyArchiveEntries(db, siteId, SITEMAP_URL_CAP, { minItems: seo.thinTermMinItems }),
  ])
  if (truncated) {
    console.warn(`[sitemap.xml] Truncated at ${SITEMAP_URL_CAP} URLs for site ${siteId}${part ? ` (part ${part})` : ''}.`)
  }

  // hreflang alternates: every member of a translation group lists every other member
  // (and itself), plus x-default pointing at the original.
  const groups = alternateGroups(entries)
  const alternatesFor = (entryId: string, sourceItemId: string | null) => {
    const group = groups.get(sourceItemId ?? entryId)
    if (!group) return ''
    const original = group.find(g => !g.sourceItemId) ?? group[0]!
    return [
      ...group.map(g => `\n    <xhtml:link rel="alternate" hreflang="${escXml(g.locale)}" href="${loc(g.path)}"/>`),
      `\n    <xhtml:link rel="alternate" hreflang="x-default" href="${loc(original.path)}"/>`,
    ].join('')
  }

  const urls: string[] = []
  const seen = new Set<string>()
  const addUrl = (path: string, lastmod: string | null | undefined, extra = '') => {
    if (seen.has(path)) return
    seen.add(path)
    const iso = toIsoDateTime(lastmod)
    urls.push(`  <url>\n    <loc>${loc(path)}</loc>${iso ? `\n    <lastmod>${iso}</lastmod>` : ''}${extra}\n  </url>`)
  }

  const home = entries.find(e => e.path === '/')
  // Left out only when a homepage item exists but isn't indexable (noindexed, or
  // canonicalised away) — listing it made Search Console report "Submitted URL marked
  // noindex". With no homepage item at all, / still serves the site's front page.
  if (home) addUrl('/', home.updatedAt, alternatesFor(home.id, home.sourceItemId))
  else if (withSiteWide && !await hasPublishedHomepage(db, siteId)) addUrl('/', null)
  if (withSiteWide) {
    const newestPost = split ? await newestPostUpdate(db, siteId) : newestOf(entries.filter(e => e.typeSlug === 'post'))
    if (newestPost) addUrl('/blog', newestPost)
  }

  for (const e of entries) {
    const image = e.ogImage && !e.ogImage.startsWith('data:')
      ? `\n    <image:image><image:loc>${escXml(absoluteUrl(e.ogImage, rawBaseUrl))}</image:loc></image:image>`
      : ''
    addUrl(e.path, e.updatedAt, `${alternatesFor(e.id, e.sourceItemId)}${image}`)
  }
  for (const t of taxonomyEntries) addUrl(t.path, t.lastmod)

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls.join('\n')}
</urlset>`
}

function newestOf(posts: { updatedAt: string }[]): string | null {
  return posts.length ? posts.reduce((max, p) => (p.updatedAt > max ? p.updatedAt : max), posts[0]!.updatedAt) : null
}

/** When the newest public post changed, for /blog's lastmod in a split sitemap's last part. */
async function newestPostUpdate(db: Db, siteId: string): Promise<string | null> {
  const [row] = await db.select({ updatedAt: contentItems.updatedAt })
    .from(contentItems)
    .innerJoin(contentTypes, eq(contentTypes.id, contentItems.typeId))
    .where(and(eq(contentItems.siteId, siteId), eq(contentItems.status, 'published'), eq(contentItems.visibility, 'public'), eq(contentTypes.slug, 'post')))
    .orderBy(desc(contentItems.updatedAt))
    .limit(1)
  return row?.updatedAt ?? null
}

async function hasPublishedHomepage(db: Db, siteId: string): Promise<boolean> {
  const row = await db.query.contentItems.findFirst({
    where: and(eq(contentItems.siteId, siteId), eq(contentItems.slug, 'home'), eq(contentItems.status, 'published'), isNull(contentItems.sourceItemId)),
    columns: { id: true },
  })
  return Boolean(row)
}
