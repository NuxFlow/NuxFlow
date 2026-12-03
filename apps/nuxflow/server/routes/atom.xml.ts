import { defineEventHandler, setHeader } from 'h3'
import type { H3Event } from 'h3'
import { withEdgeCache } from '../utils/edge-cache'
import { escXml, cdataSafe } from '../utils/xml'
import { loadPostFeed } from '../utils/post-feed'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Content-Type', 'application/atom+xml; charset=UTF-8')
  setHeader(event, 'Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400')

  return withEdgeCache(event, 3600, () => buildAtomFeed(event))
})

async function buildAtomFeed(event: H3Event) {
  const feed = await loadPostFeed(event)
  // The whole-site feed's id is the home page; a term feed's is its archive page.
  const feedId = feed.link === feed.baseUrl ? `${feed.baseUrl}/` : feed.link

  const entries = feed.entries.map(p => `  <entry>
    <title>${escXml(p.title)}</title>
    <link href="${escXml(p.url)}" />
    <id>${escXml(p.url)}</id>
    <published>${p.published.toISOString()}</published>
    <updated>${p.updated.toISOString()}</updated>
    ${p.excerpt ? `<summary type="text">${escXml(p.excerpt)}</summary>` : ''}
    ${p.html ? `<content type="html"><![CDATA[${cdataSafe(p.html)}]]></content>` : ''}
    ${p.authorName ? `<author><name>${escXml(p.authorName)}</name></author>` : ''}
  </entry>`).join('\n')

  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${escXml(feed.title)}</title>
  <link href="${escXml(feed.link)}" />
  <link rel="self" type="application/atom+xml" href="${escXml(feed.atomUrl)}" />
  <id>${escXml(feedId)}</id>
  <updated>${feed.updated.toISOString()}</updated>
  ${feed.image ? `<logo>${escXml(feed.image)}</logo>` : ''}
${entries}
</feed>`
}
