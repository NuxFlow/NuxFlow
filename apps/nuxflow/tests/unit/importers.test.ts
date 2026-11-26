import { describe, it, expect } from 'vitest'
import {
  markdownToHtml,
  parseCsvImport,
  parseGhostExport,
  parseMarkdownFile,
  parseMediumOrSubstackHtml,
} from '../../shared/lib/importers'
import { parseWxr } from '../../shared/lib/wxr-parser'

describe('importers (Ghost, Markdown, CSV, Medium/Substack, Squarespace WXR)', () => {
  it('parses Ghost export JSON with posts, pages, tags, and SEO fields', () => {
    const ghostJson = JSON.stringify({
      db: [{
        data: {
          posts: [
            {
              id: 'p1',
              title: 'Hello Ghost',
              slug: 'hello-ghost',
              html: '<p>Body from Ghost</p>',
              custom_excerpt: 'Short intro',
              feature_image: 'https://example.com/hero.jpg',
              status: 'published',
              type: 'post',
              published_at: '2026-05-01T10:00:00.000Z',
              meta_title: 'Ghost SEO',
              meta_description: 'Ghost Desc',
            },
            {
              id: 'p2',
              title: 'About Us',
              slug: 'about-us',
              plaintext: 'Line 1\n\nLine 2',
              status: 'draft',
              type: 'page',
            },
          ],
          tags: [
            { id: 't1', name: 'Updates', slug: 'updates' },
            { id: 't2', name: '#internal', slug: 'hash-internal' },
          ],
          posts_tags: [
            { post_id: 'p1', tag_id: 't1' },
            { post_id: 'p1', tag_id: 't2' },
          ],
        },
      }],
    })

    const items = parseGhostExport(ghostJson)
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      slug: 'hello-ghost',
      title: 'Hello Ghost',
      status: 'published',
      postType: 'post',
      excerpt: 'Short intro',
      ogImage: 'https://example.com/hero.jpg',
      seoTitle: 'Ghost SEO',
      seoDescription: 'Ghost Desc',
      tags: ['Updates'],
    })
    expect(items[1]).toMatchObject({
      slug: 'about-us',
      status: 'draft',
      postType: 'page',
      content: '<p>Line 1</p><p>Line 2</p>',
    })
  })

  it('parses Markdown with YAML frontmatter into HTML and metadata', () => {
    const md = `---
title: My First Post
date: 2026-06-15
tags: [nuxt, cloudflare]
categories:
  - Engineering
excerpt: Edge CMS notes
---

## Heading Two

Hello **world** with a [link](https://nuxflow.dev).

- First item
- Second item
`
    const item = parseMarkdownFile('2026-06-15-my-first-post.md', md)
    expect(item.title).toBe('My First Post')
    expect(item.slug).toBe('my-first-post')
    expect(item.status).toBe('published')
    expect(item.tags).toEqual(['nuxt', 'cloudflare'])
    expect(item.categories).toEqual(['Engineering'])
    expect(item.content).toContain('<h2>Heading Two</h2>')
    expect(item.content).toContain('<strong>world</strong>')
    expect(item.content).toContain('<ul><li>First item</li><li>Second item</li></ul>')
  })

  it('parses RFC 4180 CSV including quoted commas and Substack-style columns', () => {
    const csv = `post_id,title,subtitle,body,is_published,post_date,tags\n123.welcome-issue,"Welcome, Friends","Issue #1","Hello **subscribers**",true,2026-07-01,"news, launch"\n`
    const items = parseCsvImport(csv)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      slug: 'welcome-issue',
      title: 'Welcome, Friends',
      excerpt: 'Issue #1',
      status: 'published',
      tags: ['news', 'launch'],
    })
    expect(items[0]!.content).toContain('<strong>subscribers</strong>')
  })

  it('parses Medium and Substack HTML exports', () => {
    const html = `<!doctype html><html><head><title>Ignored</title><meta name="description" content="Medium summary"></head><body><article><h1 class="p-name">Medium Story</h1><time datetime="2026-04-10T12:00:00Z"></time><section class="e-content"><p>Story paragraph</p><img src="https://cdn.example.com/pic.jpg"></section></article></body></html>`
    const item = parseMediumOrSubstackHtml('2026-04-10_medium-story.html', html)
    expect(item).toMatchObject({
      slug: 'medium-story',
      title: 'Medium Story',
      status: 'published',
      excerpt: 'Medium summary',
      ogImage: 'https://cdn.example.com/pic.jpg',
    })
    expect(item.content).toContain('<p>Story paragraph</p>')
  })

  it('confirms Squarespace WordPress-format XML exports work with parseWxr', () => {
    const sqXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <title>Squarespace Site</title>
    <item>
      <title>Squarespace Post</title>
      <wp:post_name>squarespace-post</wp:post_name>
      <wp:status>publish</wp:status>
      <wp:post_type>post</wp:post_type>
      <wp:post_date_gmt>2026-03-01 09:00:00</wp:post_date_gmt>
      <content:encoded><![CDATA[<p>Exported from Squarespace.</p>]]></content:encoded>
    </item>
  </channel>
</rss>`
    const parsed = parseWxr(sqXml)
    expect(parsed.items).toHaveLength(1)
    expect(parsed.items[0]).toMatchObject({
      title: 'Squarespace Post',
      slug: 'squarespace-post',
      status: 'published',
      postType: 'post',
    })
  })

  it('renders fenced code blocks and blockquotes safely in markdownToHtml', () => {
    const html = markdownToHtml('> A quote\n\n```ts\nconst x = 1 < 2\n```')
    expect(html).toContain('<blockquote><p>A quote</p></blockquote>')
    expect(html).toContain('<pre><code>const x = 1 &lt; 2</code></pre>')
  })
})
