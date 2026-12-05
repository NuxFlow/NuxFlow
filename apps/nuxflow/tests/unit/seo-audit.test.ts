import { describe, it, expect } from 'vitest'
import { analyzeContentForAudit, buildSeoAudit, LARGE_IMAGE_BYTES, type AuditItemInput } from '../../server/utils/seo-audit'
import { parseSeoSettings } from '../../server/utils/seo'

const BASE_SEO = parseSeoSettings({
  'seo.description': 'Default site meta description for testing.',
  'seo.og_image': 'https://cdn.example.com/default-og.jpg',
})

function baseItem(overrides: Partial<AuditItemInput> = {}): AuditItemInput {
  return {
    id: 'item-1',
    title: 'Edge CMS Guide',
    path: '/edge-cms-guide',
    slug: 'edge-cms-guide',
    typeSlug: 'post',
    typeName: 'Post',
    isPublic: true,
    seoTitle: 'Edge CMS Guide',
    description: 'A complete guide to running an edge-native CMS on Cloudflare Workers.',
    hasOwnDescription: true,
    ogImage: 'https://cdn.example.com/guide.jpg',
    noindex: false,
    canonicalUrl: null,
    wordCount: 450,
    h1Count: 1,
    missingAltImages: 0,
    ...overrides,
  }
}

describe('analyzeContentForAudit', () => {
  it('extracts links, images, missing alt text, H1 count, and word count from TipTap JSON', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'First Heading' }] },
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Second Heading' }] },
        { type: 'image', attrs: { src: 'https://cdn.example.com/a.jpg', alt: '' } },
        { type: 'image', attrs: { src: 'https://cdn.example.com/b.jpg', alt: 'A sunset' } },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Read our ' },
            { type: 'text', text: 'about page', marks: [{ type: 'link', attrs: { href: '/about' } }] },
          ],
        },
      ],
    }
    const signals = analyzeContentForAudit(doc)
    expect(signals.isCanvas).toBe(false)
    expect(signals.h1Count).toBe(2)
    expect(signals.missingAltImages).toBe(1)
    expect(signals.imageUrls).toEqual(['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg'])
    expect(signals.internalLinks).toEqual(['/about'])
    expect(signals.wordCount).toBeGreaterThanOrEqual(7)
  })

  it('extracts signals from Canvas blocks including hero H1, gallery alt text, and HTML links', () => {
    const canvas = {
      type: 'canvas',
      blocks: [
        { type: 'canvas-hero', props: { headline: 'Welcome Home', subtext: 'Built on Cloudflare.' } },
        { type: 'canvas-image', props: { src: 'https://cdn.example.com/hero.jpg', alt: '' } },
        {
          type: 'canvas-gallery',
          props: {
            images: JSON.stringify([
              { url: 'https://cdn.example.com/g1.jpg', alt: 'Gallery one' },
              { url: 'https://cdn.example.com/g2.jpg' },
            ]),
          },
        },
        { type: 'canvas-text', props: { content: '<p>See <a href="/contact">contact</a> <img src="https://cdn.example.com/in.jpg"></p>' } },
      ],
    }
    const signals = analyzeContentForAudit(canvas)
    expect(signals.isCanvas).toBe(true)
    expect(signals.h1Count).toBe(1)
    expect(signals.missingAltImages).toBe(3)
    expect(signals.internalLinks).toEqual(['/contact'])
    expect(signals.imageUrls).toContain('https://cdn.example.com/hero.jpg')
    expect(signals.imageUrls).toContain('https://cdn.example.com/g2.jpg')
  })
})

describe('buildSeoAudit — extended checks', () => {
  it('flags missing alt text, multiple H1s, missing Canvas H1, thin content, and slug issues', () => {
    const report = buildSeoAudit([
      baseItem({
        id: 'p1',
        slug: 'This_Is_A_Very_Long_And_Messy_Slug_With_Underscores_And_Uppercase_Letters_Over_Seventy_Five_Chars',
        missingAltImages: 2,
        h1Count: 2,
        wordCount: 42,
      }),
      baseItem({
        id: 'p2',
        path: '/landing',
        slug: 'landing',
        typeSlug: 'page',
        isCanvas: true,
        h1Count: 0,
        wordCount: 200,
      }),
    ], BASE_SEO, { truncated: false })

    const p1Codes = report.items.find(i => i.id === 'p1')!.issues.map(x => x.code)
    expect(p1Codes).toContain('missing_alt_text')
    expect(p1Codes).toContain('multiple_h1')
    expect(p1Codes).toContain('thin_content')
    expect(p1Codes).toContain('slug_issue')

    const p2Codes = report.items.find(i => i.id === 'p2')!.issues.map(x => x.code)
    expect(p2Codes).toContain('missing_h1')
    expect(p2Codes).not.toContain('thin_content')
  })

  it('checks focus keyword across title, description, slug, and body text', () => {
    const report = buildSeoAudit([
      baseItem({
        id: 'kw-gap',
        title: 'Getting Started',
        seoTitle: 'Getting Started',
        slug: 'getting-started',
        description: 'A detailed overview of how to set up your new site quickly.',
        focusKeyword: 'edge cms',
        bodyText: 'This article covers setup steps without using the keyword.',
      }),
      baseItem({
        id: 'kw-ok',
        title: 'Edge CMS Setup',
        seoTitle: 'Edge CMS Setup',
        slug: 'edge-cms-setup',
        description: 'Learn how to launch an edge CMS on Cloudflare Workers today.',
        focusKeyword: 'edge cms',
        bodyText: 'An edge CMS runs close to your visitors.',
      }),
    ], BASE_SEO, { truncated: false })

    const gap = report.items.find(i => i.id === 'kw-gap')!.issues.find(x => x.code === 'focus_keyword_missing')
    expect(gap).toBeDefined()
    expect(gap!.message).toContain('title')
    expect(gap!.message).toContain('description')
    expect(gap!.message).toContain('slug')
    expect(gap!.message).toContain('body text')

    const ok = report.items.find(i => i.id === 'kw-ok')
    expect(ok?.issues.some(x => x.code === 'focus_keyword_missing')).toBeFalsy()
  })

  it('flags orphan pages and oversized images', () => {
    const largeImageSizes = new Map([['https://cdn.example.com/huge.png', LARGE_IMAGE_BYTES * 3]])
    const report = buildSeoAudit([
      baseItem({ id: 'home', path: '/', slug: 'home', typeSlug: 'page', internalLinks: ['/linked'] }),
      baseItem({ id: 'linked', path: '/linked', slug: 'linked', typeSlug: 'page', ogImage: 'https://cdn.example.com/huge.png' }),
      baseItem({ id: 'menu-linked', path: '/pricing', slug: 'pricing', typeSlug: 'page' }),
      baseItem({ id: 'orphan', path: '/forgotten', slug: 'forgotten', typeSlug: 'page' }),
    ], BASE_SEO, {
      truncated: false,
      validPaths: new Set(['/', '/linked', '/pricing', '/forgotten']),
      menuLinkedPaths: new Set(['/pricing']),
      largeImageSizes,
    })

    expect(report.items.find(i => i.id === 'orphan')?.issues.some(x => x.code === 'orphan_page')).toBe(true)
    expect(report.items.find(i => i.id === 'linked')?.issues.some(x => x.code === 'orphan_page')).toBeFalsy()
    expect(report.items.find(i => i.id === 'menu-linked')?.issues.some(x => x.code === 'orphan_page')).toBeFalsy()
    expect(report.items.find(i => i.id === 'linked')?.issues.some(x => x.code === 'oversized_image')).toBe(true)
  })
})

describe('links to other websites (SEO audit C9)', () => {
  it('collects outbound links from TipTap, HTML and Canvas link fields, but not images or internal links', () => {
    const tiptap = analyzeContentForAudit({
      type: 'doc',
      content: [{ type: 'paragraph', content: [
        { type: 'text', text: 'see', marks: [{ type: 'link', attrs: { href: 'https://example.org/page#part' } }] },
        { type: 'text', text: 'home', marks: [{ type: 'link', attrs: { href: '/about' } }] },
      ] }],
    })
    expect(tiptap.externalLinks).toEqual(['https://example.org/page'])

    const canvas = analyzeContentForAudit({
      type: 'canvas',
      blocks: [
        { type: 'canvas-hero', props: { headline: 'Hi', buttonUrl: 'https://shop.example.com/', image: 'https://cdn.example.com/x.jpg' } },
        { type: 'canvas-text', props: { html: '<p><a href="http://old.example.net/a?x=1&amp;y=2">x</a></p>' } },
        { type: 'canvas-features', props: { items: [{ title: 'A', link: 'https://docs.example.com/a' }] } },
        { type: 'canvas-text', props: { note: 'https://not-a-link-field.example.com' } },
      ],
    })
    expect(canvas.externalLinks.sort()).toEqual(['http://old.example.net/a?x=1&y=2', 'https://docs.example.com/a', 'https://shop.example.com/'])
  })

  it('reports a page whose outbound link is broken, and sums the links in a site check', () => {
    const states = new Map([
      ['https://gone.example.com/', { broken: 'page not found', checked: true }],
      ['https://fine.example.com/', { broken: null, checked: true }],
      ['https://new.example.com/', { broken: null, checked: false }],
    ])
    const audit = buildSeoAudit([
      baseItem({ externalLinks: ['https://gone.example.com/', 'https://fine.example.com/'] }),
      baseItem({ id: 'item-2', path: '/other', title: 'Other page', seoTitle: 'Other page', description: 'Another description long enough to pass the length checks here.', externalLinks: ['https://new.example.com/'] }),
    ], BASE_SEO, { truncated: false, outboundLinks: states })
    const first = audit.items.find(i => i.id === 'item-1')!
    expect(first.issues.find(x => x.code === 'broken_outbound_link')?.message).toContain('https://gone.example.com/ (page not found)')
    expect(audit.items.find(i => i.id === 'item-2')?.issues.some(x => x.code === 'broken_outbound_link') ?? false).toBe(false)
    const check = audit.site.find(s => s.id === 'outbound_links')!
    expect(check.severity).toBe('warning')
    expect(check.message).toContain('3 links')
    expect(check.message).toContain("1 haven't been checked yet")
  })
})
