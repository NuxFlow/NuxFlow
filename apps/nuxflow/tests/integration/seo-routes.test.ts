import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedContentType, seedContentItem, seedSetting } from '../helpers/seed'
import { taxonomies, taxonomyTerms, contentTaxonomyTerms } from '@nuxflow/db/schema'
import { ulid } from 'ulid'
import robotsHandler from '../../server/routes/robots.txt'
import sitemapHandler from '../../server/routes/sitemap.xml'
import { SITEMAP_LIMITS } from '../../server/utils/sitemap-entries'
import feedHandler from '../../server/routes/feed.xml'
import atomHandler from '../../server/routes/atom.xml'
import llmsHandler from '../../server/routes/llms.txt'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const SITE = 'site-seo-routes-01'
let authorId: string
let typeId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()

  await seedSite(db, { id: SITE, domain: 'seo.localhost', name: 'SEO Test Site' })
  typeId = await seedContentType(db, SITE, { slug: 'post', name: 'Post', singularName: 'Post' })
  authorId = await seedUser(db, { name: 'Jane Author', email: 'jane@seo.test' })

  // Public post with OG image and named author
  await seedContentItem(db, SITE, typeId, {
    slug: 'hello-world',
    title: 'Hello World',
    status: 'published',
    visibility: 'public',
    ogImage: 'https://example.com/og.jpg',
    excerpt: 'My first post excerpt',
    authorId,
    publishedAt: new Date(Date.now() - 60_000).toISOString(),
  })

  // Public post without image or author
  await seedContentItem(db, SITE, typeId, {
    slug: 'no-image-post',
    title: 'No Image Post',
    status: 'published',
    visibility: 'public',
    publishedAt: new Date(Date.now() - 120_000).toISOString(),
  })

  // Draft — must be excluded from all feeds and sitemap
  await seedContentItem(db, SITE, typeId, {
    slug: 'draft-post',
    title: 'Draft Post',
    status: 'draft',
    visibility: 'public',
  })

  // Members-only — must be excluded from all public feeds and sitemap
  await seedContentItem(db, SITE, typeId, {
    slug: 'members-post',
    title: 'Members Post',
    status: 'published',
    visibility: 'members',
  })

  // Public post whose TipTap content carries a javascript: URL in both a
  // link mark and an image node — must be neutralized in the RSS output.
  await seedContentItem(db, SITE, typeId, {
    slug: 'xss-post',
    title: 'XSS Post',
    status: 'published',
    visibility: 'public',
    content: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Click',
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
            },
          ],
        },
        {
          type: 'image',
          attrs: { src: 'javascript:alert(2)', alt: 'evil' },
        },
      ],
    },
    publishedAt: new Date(Date.now() - 30_000).toISOString(),
  })

  await seedSetting(db, SITE, 'seo.description', 'A great test site for SEO testing')
})

afterAll(teardownTestDb)

type HandlerFn = (e: H3Event) => Promise<unknown>

function mkEvent() {
  return createMockEvent({ siteId: SITE }) as unknown as H3Event
}

// ---------------------------------------------------------------------------
// robots.txt
// ---------------------------------------------------------------------------

describe('GET /robots.txt', () => {
  it('includes standard crawler rules by default', async () => {
    const result = await (robotsHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('User-agent: *')
    expect(result).toContain('Allow: /')
    expect(result).toContain('Disallow: /admin')
    expect(result).toContain('Disallow: /api')
  })

  it('includes sitemap link pointing to site domain', async () => {
    const result = await (robotsHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('Sitemap: https://seo.localhost/sitemap.xml')
  })

  it('allows AI crawlers by default (no per-bot rules)', async () => {
    const result = await (robotsHandler as HandlerFn)(mkEvent()) as string
    expect(result).not.toContain('User-agent: GPTBot')
    expect(result).not.toContain('User-agent: ClaudeBot')
    expect(result).not.toContain('User-agent: PerplexityBot')
  })

  it('signals search=no when seo.robots is noindex, but keeps crawling allowed so the noindex header is seen', async () => {
    const db = getCurrentTestDb()
    const noindexSite = 'site-seo-noindex'
    await seedSite(db, { id: noindexSite, domain: 'noindex.localhost' })
    await seedSetting(db, noindexSite, 'seo.robots', 'noindex')
    const event = createMockEvent({ siteId: noindexSite }) as unknown as H3Event
    const result = await (robotsHandler as HandlerFn)(event) as string
    expect(result).toContain('Content-Signal: search=no, ai-input=no, ai-train=no')
    expect(result).toContain('Allow: /')
    expect(result.split('\n')).not.toContain('Disallow: /')
  })

  it('adds per-bot Disallow blocks when seo.ai_crawlers is disallow', async () => {
    const db = getCurrentTestDb()
    const aiBlockSite = 'site-seo-ai-block'
    await seedSite(db, { id: aiBlockSite, domain: 'aiblock.localhost' })
    await seedSetting(db, aiBlockSite, 'seo.ai_crawlers', 'disallow')
    const event = createMockEvent({ siteId: aiBlockSite }) as unknown as H3Event
    const result = await (robotsHandler as HandlerFn)(event) as string
    expect(result).toContain('User-agent: GPTBot')
    expect(result).toContain('User-agent: ClaudeBot')
    expect(result).toContain('User-agent: PerplexityBot')
    expect(result).toContain('User-agent: ChatGPT-User')
    expect(result).toContain('User-agent: anthropic-ai')
    // Global allow must still appear for regular crawlers
    expect(result).toContain('User-agent: *')
    expect(result).toContain('Allow: /')
  })

  it('prefers canonical URL over site domain in sitemap link', async () => {
    const db = getCurrentTestDb()
    const canonSite = 'site-seo-canon'
    await seedSite(db, { id: canonSite, domain: 'canon.localhost' })
    await seedSetting(db, canonSite, 'seo.canonical_url', 'https://www.mysite.com')
    const event = createMockEvent({ siteId: canonSite }) as unknown as H3Event
    const result = await (robotsHandler as HandlerFn)(event) as string
    expect(result).toContain('Sitemap: https://www.mysite.com/sitemap.xml')
    expect(result).not.toContain('canon.localhost')
  })
})

// ---------------------------------------------------------------------------
// sitemap.xml
// ---------------------------------------------------------------------------

describe('GET /sitemap.xml', () => {
  it('declares the image namespace', async () => {
    const result = await (sitemapHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"')
  })

  it('includes the homepage and blog index, but not internal search results', async () => {
    const result = await (sitemapHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('<loc>https://seo.localhost/</loc>')
    expect(result).toContain('<loc>https://seo.localhost/blog</loc>')
    expect(result).not.toContain('<loc>https://seo.localhost/search</loc>')
  })

  it('includes published public content items', async () => {
    const result = await (sitemapHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('https://seo.localhost/hello-world')
    expect(result).toContain('https://seo.localhost/no-image-post')
  })

  it('excludes draft content', async () => {
    const result = await (sitemapHandler as HandlerFn)(mkEvent()) as string
    expect(result).not.toContain('/draft-post')
  })

  it('excludes members-only content', async () => {
    const result = await (sitemapHandler as HandlerFn)(mkEvent()) as string
    expect(result).not.toContain('/members-post')
  })

  it('includes image:image tag for posts with ogImage', async () => {
    const result = await (sitemapHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('<image:image>')
    expect(result).toContain('<image:loc>https://example.com/og.jpg</image:loc>')
  })

  it('does not include image:image for posts without ogImage', async () => {
    const result = await (sitemapHandler as HandlerFn)(mkEvent()) as string
    // Only the post with ogImage generates an image:image tag
    const imageTagCount = (result.match(/<image:image>/g) ?? []).length
    expect(imageTagCount).toBe(1)
  })

  describe('split into a sitemap index when the site is large', () => {
    const was = SITEMAP_LIMITS.itemsPerFile
    beforeAll(() => { SITEMAP_LIMITS.itemsPerFile = 1 })
    afterAll(() => { SITEMAP_LIMITS.itemsPerFile = was })
    const partEvent = (part: string) => createMockEvent({ siteId: SITE, query: { part } }) as unknown as H3Event

    it('lists one part per page of originals plus the extras part', async () => {
      const result = await (sitemapHandler as HandlerFn)(mkEvent()) as string
      expect(result).toContain('<sitemapindex')
      const parts = result.match(/<loc>[^<]+<\/loc>/g) ?? []
      expect(parts.length).toBeGreaterThan(2)
      expect(parts[0]).toBe('<loc>https://seo.localhost/sitemap.xml?part=1</loc>')
    })

    it('puts every page in exactly one part, and the blog index in the last', async () => {
      const index = await (sitemapHandler as HandlerFn)(mkEvent()) as string
      const count = (index.match(/<sitemap>/g) ?? []).length
      const all: string[] = []
      for (let i = 1; i <= count; i++) {
        const xml = await (sitemapHandler as HandlerFn)(partEvent(String(i))) as string
        expect(xml).toContain('<urlset')
        all.push(...(xml.match(/<url>\s*<loc>[^<]+<\/loc>/g) ?? []).map(m => m.replace(/<url>\s*<loc>|<\/loc>/g, '')))
        if (i === count) expect(xml).toContain('<loc>https://seo.localhost/blog</loc>')
        else expect(xml).not.toContain('<loc>https://seo.localhost/blog</loc>')
      }
      expect(all).toContain('https://seo.localhost/hello-world')
      expect(all).toContain('https://seo.localhost/no-image-post')
      expect(all).not.toContain('https://seo.localhost/draft-post')
      expect(new Set(all).size).toBe(all.length)
    })

    it('404s a part past the end', async () => {
      await expect((sitemapHandler as HandlerFn)(partEvent('999'))).rejects.toMatchObject({ statusCode: 404 })
    })
  })

  it('404s a part when the sitemap is not split', async () => {
    await expect((sitemapHandler as HandlerFn)(createMockEvent({ siteId: SITE, query: { part: '1' } }) as unknown as H3Event)).rejects.toMatchObject({ statusCode: 404 })
  })
})

// ---------------------------------------------------------------------------
// feed.xml
// ---------------------------------------------------------------------------

describe('GET /feed.xml', () => {
  it('is valid RSS 2.0 with required namespaces and channel metadata', async () => {
    const result = await (feedHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('version="2.0"')
    expect(result).toContain('xmlns:content="http://purl.org/rss/1.0/modules/content/"')
    expect(result).toContain('xmlns:dc="http://purl.org/dc/elements/1.1/"')
    expect(result).toContain('xmlns:media="http://search.yahoo.com/mrss/"')
    expect(result).toContain('xmlns:atom="http://www.w3.org/2005/Atom"')
    expect(result).toContain('<language>en</language>')
    expect(result).toMatch(/<lastBuildDate>[^<]+GMT<\/lastBuildDate>/)
  })

  it('includes published public posts', async () => {
    const result = await (feedHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('Hello World')
    expect(result).toContain('https://seo.localhost/hello-world')
  })

  it('excludes draft posts', async () => {
    const result = await (feedHandler as HandlerFn)(mkEvent()) as string
    expect(result).not.toContain('Draft Post')
  })

  it('excludes members-only posts', async () => {
    const result = await (feedHandler as HandlerFn)(mkEvent()) as string
    expect(result).not.toContain('Members Post')
  })

  it('includes dc:creator element for posts with a named author', async () => {
    const result = await (feedHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('<dc:creator>Jane Author</dc:creator>')
    expect(result).not.toContain('<author>Jane Author</author>')
  })

  it('includes media:thumbnail and media:content for posts with ogImage', async () => {
    const result = await (feedHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('<media:thumbnail url="https://example.com/og.jpg"')
    expect(result).toContain('<media:content url="https://example.com/og.jpg" medium="image"')
  })

  it('includes excerpt as description', async () => {
    const result = await (feedHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('My first post excerpt')
  })

  it('includes Atom alternate link pointing to atom.xml', async () => {
    const result = await (feedHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('rel="alternate" type="application/atom+xml"')
    expect(result).toContain('/atom.xml')
  })

  it('strips javascript: URLs from links and images in TipTap content', async () => {
    const result = await (feedHandler as HandlerFn)(mkEvent()) as string
    expect(result).not.toContain('javascript:alert')
    expect(result).toContain('<a href="">Click</a>')
    expect(result).toContain('<img src="" alt="evil" loading="lazy">')
  })

  it('lists posts only, not the pages of the site', async () => {
    const db = getCurrentTestDb()
    const pageType = await seedContentType(db, SITE, { slug: 'page', name: 'Page', singularName: 'Page' })
    await seedContentItem(db, SITE, pageType, { slug: 'about-us', title: 'About Us Page', status: 'published', visibility: 'public' })
    const result = await (feedHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('Hello World')
    expect(result).not.toContain('About Us Page')
  })
})

// ---------------------------------------------------------------------------
// atom.xml
// ---------------------------------------------------------------------------

describe('GET /atom.xml', () => {
  it('is valid Atom 1.0', async () => {
    const result = await (atomHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('<?xml version="1.0"')
    expect(result).toContain('<feed xmlns="http://www.w3.org/2005/Atom"')
    expect(result).toContain('</feed>')
  })

  it('includes feed-level title and link', async () => {
    const result = await (atomHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('<title>SEO Test Site</title>')
    expect(result).toContain('<link href="https://seo.localhost"')
    expect(result).toContain('rel="self"')
  })

  it('includes entry elements for published public posts', async () => {
    const result = await (atomHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('<entry>')
    expect(result).toContain('Hello World')
    expect(result).toContain('https://seo.localhost/hello-world')
  })

  it('includes ISO 8601 updated and published dates in entries', async () => {
    const result = await (atomHandler as HandlerFn)(mkEvent()) as string
    // ISO 8601 format: YYYY-MM-DDTHH:mm:ss.sssZ
    expect(result).toMatch(/<published>\d{4}-\d{2}-\d{2}T/)
    expect(result).toMatch(/<updated>\d{4}-\d{2}-\d{2}T/)
  })

  it('includes author element for entries with a named author', async () => {
    const result = await (atomHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('<author><name>Jane Author</name></author>')
  })

  it('excludes draft and members-only posts', async () => {
    const result = await (atomHandler as HandlerFn)(mkEvent()) as string
    expect(result).not.toContain('Draft Post')
    expect(result).not.toContain('Members Post')
  })

  it('neutralizes javascript: URLs in link marks and image nodes', async () => {
    const result = await (atomHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('XSS Post')
    expect(result).not.toContain('javascript:')
  })
})

describe('feed item links', () => {
  it('list each post once, in its original language (no translations) in both feeds', async () => {
    const db = getCurrentTestDb()
    const site = 'site-seo-routes-translations'
    await seedSite(db, { id: site, domain: 'translations.localhost' })
    const postType = await seedContentType(db, site, { slug: 'post', name: 'Post', singularName: 'Post' })
    const original = await seedContentItem(db, site, postType, { slug: 'harvest', title: 'Harvest' })
    await seedContentItem(db, site, postType, { slug: 'harvest-es', title: 'Cosecha', locale: 'es', sourceItemId: original })

    const event = () => createMockEvent({ siteId: site }) as unknown as H3Event
    for (const handler of [feedHandler, atomHandler]) {
      const xml = await (handler as HandlerFn)(event()) as string
      expect(xml).toContain('https://translations.localhost/harvest')
      expect(xml).not.toContain('Cosecha')
      expect(xml).not.toContain('harvest-es')
    }
  })

  it('respects seo.og_image, seo.feed_limit, seo.feed_summaries_only, and per-term Atom feeds', async () => {
    const db = getCurrentTestDb()
    const site = 'site-seo-routes-feed-opts'
    await seedSite(db, { id: site, domain: 'feedopts.localhost', name: 'Feed Opts', locale: 'fr' })
    await seedSetting(db, site, 'seo.og_image', 'https://feedopts.localhost/logo.png')
    await seedSetting(db, site, 'seo.feed_limit', 1)
    await seedSetting(db, site, 'seo.feed_summaries_only', true)
    const postType = await seedContentType(db, site, { slug: 'post', name: 'Post', singularName: 'Post' })
    const p1 = await seedContentItem(db, site, postType, {
      slug: 'first-post',
      title: 'First Post',
      excerpt: 'Summary one',
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Full body one' }] }] },
      publishedAt: new Date(Date.now() - 60_000).toISOString(),
    })
    await seedContentItem(db, site, postType, {
      slug: 'second-post',
      title: 'Second Post',
      excerpt: 'Summary two',
      publishedAt: new Date(Date.now() - 10_000).toISOString(),
    })

    const taxId = ulid()
    const termId = ulid()
    await db.insert(taxonomies).values({ id: taxId, siteId: site, slug: 'category', name: 'Category', isHierarchical: true })
    await db.insert(taxonomyTerms).values({ id: termId, taxonomyId: taxId, slug: 'news', name: 'News' })
    await db.insert(contentTaxonomyTerms).values({ contentItemId: p1, termId })

    const rss = await (feedHandler as HandlerFn)(createMockEvent({ siteId: site }) as unknown as H3Event) as string
    expect(rss).toContain('<language>fr</language>')
    expect(rss).toContain('<image><url>https://feedopts.localhost/logo.png</url>')
    expect(rss).toContain('Second Post')
    expect(rss).not.toContain('First Post')
    expect(rss).not.toContain('<content:encoded>')

    const termAtom = await (atomHandler as HandlerFn)(
      createMockEvent({ siteId: site, query: { taxonomy: 'category', term: 'news' } }) as unknown as H3Event,
    ) as string
    expect(termAtom).toContain('<title>Feed Opts — News</title>')
    expect(termAtom).toContain('/atom.xml?taxonomy=category&amp;term=news')
    expect(termAtom).toContain('<logo>https://feedopts.localhost/logo.png</logo>')
    expect(termAtom).toContain('First Post')
    expect(termAtom).toContain('Summary one')
    expect(termAtom).not.toContain('Full body one')
    expect(termAtom).not.toContain('Second Post')

    await expect(
      (atomHandler as HandlerFn)(createMockEvent({ siteId: site, query: { taxonomy: 'category', term: 'nope' } }) as unknown as H3Event),
    ).rejects.toMatchObject({ statusCode: 404 })
  })
})

// ---------------------------------------------------------------------------
// llms.txt
// ---------------------------------------------------------------------------

describe('GET /llms.txt', () => {
  it('starts with the site name as an h1 heading', async () => {
    const result = await (llmsHandler as HandlerFn)(mkEvent()) as string
    expect(result.trim()).toMatch(/^# SEO Test Site/)
  })

  it('includes the site description as a blockquote', async () => {
    const result = await (llmsHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('> A great test site for SEO testing')
  })

  it('lists published public content, linking each page\'s Markdown alternate', async () => {
    const result = await (llmsHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('[Hello World](https://seo.localhost/hello-world.md)')
    expect(result).toContain('[No Image Post](https://seo.localhost/no-image-post.md)')
  })

  it('excludes draft content from the listing', async () => {
    const result = await (llmsHandler as HandlerFn)(mkEvent()) as string
    expect(result).not.toContain('Draft Post')
  })

  it('excludes members-only content from the listing', async () => {
    const result = await (llmsHandler as HandlerFn)(mkEvent()) as string
    expect(result).not.toContain('Members Post')
  })

  it('includes excerpt inline after the link', async () => {
    const result = await (llmsHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('My first post excerpt')
  })

  it('has an Optional section with llms-full.txt, the sitemap, and feeds', async () => {
    const result = await (llmsHandler as HandlerFn)(mkEvent()) as string
    expect(result).toContain('## Optional')
    expect(result).toContain('/llms-full.txt')
    expect(result).toContain('/sitemap.xml')
    expect(result).toContain('/feed.xml')
    expect(result).toContain('/atom.xml')
    // No hosting plan = developer tools included, so the team's MCP address is listed.
    expect(result).toContain('/api/v1/mcp')
  })

  it('no longer advertises the JSON API, which robots.txt disallows', async () => {
    const result = await (llmsHandler as HandlerFn)(mkEvent()) as string
    expect(result).not.toContain('/api/public/')
  })
})
