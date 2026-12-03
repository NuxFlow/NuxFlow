import { defineEventHandler, setHeader } from 'h3'
import type { H3Event } from 'h3'
import { withEdgeCache } from '../utils/edge-cache'
import { escXml, cdataSafe } from '../utils/xml'
import { loadPostFeed } from '../utils/post-feed'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Content-Type', 'application/rss+xml; charset=UTF-8')
  setHeader(event, 'Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400')

  return withEdgeCache(event, 3600, () => buildFeed(event))
})

async function buildFeed(event: H3Event) {
  const feed = await loadPostFeed(event)
  const title = escXml(feed.title)
  const link = escXml(feed.link)

  const items = feed.entries.map((p) => {
    const url = escXml(p.url)
    return `
    <item>
      <title><![CDATA[${cdataSafe(p.title)}]]></title>
      <link>${url}</link>
      <guid isPermaLink="true">${url}</guid>
      <pubDate>${p.published.toUTCString()}</pubDate>
      ${p.excerpt ? `<description><![CDATA[${cdataSafe(p.excerpt)}]]></description>` : ''}
      ${p.html ? `<content:encoded><![CDATA[${cdataSafe(p.html)}]]></content:encoded>` : ''}
      ${p.authorName ? `<dc:creator>${escXml(p.authorName)}</dc:creator>` : ''}
      ${p.image ? `<media:thumbnail url="${escXml(p.image)}" /><media:content url="${escXml(p.image)}" medium="image" />` : ''}
    </item>`
  }).join('')

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"
     xmlns:atom="http://www.w3.org/2005/Atom"
     xmlns:content="http://purl.org/rss/1.0/modules/content/"
     xmlns:dc="http://purl.org/dc/elements/1.1/"
     xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>${title}</title>
    <link>${link}</link>
    <description>Latest posts from ${title}</description>
    <language>${escXml(feed.language)}</language>
    <lastBuildDate>${feed.updated.toUTCString()}</lastBuildDate>
    ${feed.image ? `<image><url>${escXml(feed.image)}</url><title>${title}</title><link>${link}</link></image>` : ''}
    <atom:link href="${escXml(feed.rssUrl)}" rel="self" type="application/rss+xml" />
    <atom:link href="${escXml(feed.atomUrl)}" rel="alternate" type="application/atom+xml" />
    ${items}
  </channel>
</rss>`
}
