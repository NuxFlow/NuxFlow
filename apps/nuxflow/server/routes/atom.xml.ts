import { defineEventHandler, getQuery, setHeader } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import type { H3Event } from 'h3'
import { useReplicaDb } from '../utils/db'
import { getFeedSite, getPublishedPostsForFeed } from '@nuxflow/db/queries'
import { withEdgeCache } from '../utils/edge-cache'
import { escXml, cdataSafe } from '../utils/xml'
import { getSeoSettings, siteBaseUrl, withPublicPaths } from '../utils/seo'
import { renderTipTap } from '../../shared/lib/render-tiptap'
import { absoluteUrl, absolutizeHtmlUrls } from '../utils/media-url'
import { resolvePublicTermFilter, termArchivePath, termAtomFeedPath } from '../utils/taxonomy'
import { requireSiteId } from '../utils/site-context'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Content-Type', 'application/atom+xml; charset=UTF-8')
  setHeader(event, 'Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400')

  return withEdgeCache(event, 3600, () => buildAtomFeed(event))
})

async function buildAtomFeed(event: H3Event) {
  // Anonymous, read-only, edge-cached — safe to read from a D1 read replica when one is
  // enabled (see the "D1 read replication" note on useReplicaDb in server/utils/db.ts).
  const db = useReplicaDb(event)
  const siteId = requireSiteId(event)
  const config = useRuntimeConfig()

  const query = getQuery(event)
  const taxonomySlug = typeof query.taxonomy === 'string' ? query.taxonomy : ''
  const termSlug = typeof query.term === 'string' ? query.term : ''
  const termFilter = taxonomySlug && termSlug ? await resolvePublicTermFilter(db, siteId, taxonomySlug, termSlug) : null
  if ((taxonomySlug || termSlug) && !termFilter) throw notFound('Feed not found')

  const [site, seo] = await Promise.all([
    getFeedSite(db, siteId),
    getSeoSettings(db, siteId),
  ])
  const posts = await getPublishedPostsForFeed(db, siteId, seo.feedLimit, termFilter?.termIds)

  // The canonical host when one is set (Admin → SEO), like the sitemap and page canonicals.
  const baseUrl = siteBaseUrl(seo, site?.domain, String(config.public.siteUrl ?? ''))
  const siteName = site?.name ?? 'NuxFlow'
  const feedTitle = termFilter ? `${siteName} — ${termFilter.term.name}` : siteName
  const feedLink = termFilter ? `${baseUrl}${termArchivePath(taxonomySlug, termSlug)}` : baseUrl
  const selfLink = termFilter ? `${baseUrl}${termAtomFeedPath(taxonomySlug, termSlug)}` : `${baseUrl}/atom.xml`
  const feedId = termFilter ? feedLink : `${baseUrl}/`
  const feedLogo = seo.ogImage ? absoluteUrl(seo.ogImage, baseUrl) : null

  const updated = posts[0]?.updatedAt ?? new Date().toISOString()

  const entries = (await withPublicPaths(db, siteId, posts)).map((p) => {
    const contentObj = p.content as Record<string, unknown> | null
    const isCanvas = contentObj?.type === 'canvas'
    const html = !seo.feedSummariesOnly && !isCanvas && contentObj ? absolutizeHtmlUrls(renderTipTap(contentObj), baseUrl) : ''
    const url = `${baseUrl}${p.path}`
    const pub = new Date(p.publishedAt ?? p.updatedAt).toISOString()
    const mod = new Date(p.updatedAt).toISOString()
    return `  <entry>
    <title>${escXml(p.title)}</title>
    <link href="${escXml(url)}" />
    <id>${escXml(url)}</id>
    <published>${pub}</published>
    <updated>${mod}</updated>
    ${p.excerpt ? `<summary type="text">${escXml(p.excerpt)}</summary>` : ''}
    ${html ? `<content type="html"><![CDATA[${cdataSafe(html)}]]></content>` : ''}
    ${p.authorName ? `<author><name>${escXml(p.authorName)}</name></author>` : ''}
  </entry>`
  }).join('\n')

  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${escXml(feedTitle)}</title>
  <link href="${escXml(feedLink)}" />
  <link rel="self" type="application/atom+xml" href="${escXml(selfLink)}" />
  <id>${escXml(feedId)}</id>
  <updated>${new Date(updated).toISOString()}</updated>
  ${feedLogo ? `<logo>${escXml(feedLogo)}</logo>` : ''}
${entries}
</feed>`
}
