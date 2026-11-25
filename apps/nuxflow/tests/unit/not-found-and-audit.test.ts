import { describe, it, expect } from 'vitest'
import { isLoggableNotFoundPath } from '../../server/utils/not-found-log'
import { buildSeoAudit, extractInternalLinks } from '../../server/utils/seo-audit'
import type { SeoSettings } from '../../server/utils/seo'

const baseSeo: SeoSettings = {
  titlePattern: '{title} | {site}',
  description: 'A site description.',
  ogImage: 'https://example.com/og.png',
  ogType: 'website',
  twitterCard: 'summary_large_image',
  twitterSite: '',
  noindex: false,
  noindexContentTypes: [],
  noindexTaxonomies: [],
  aiCrawlers: 'allow',
  verification: { google: 'g', bing: '' },
  indexnowEnabled: true,
}

describe('404 log filtering', () => {
  it('logs real missing page paths and ignores scanner/asset noise', () => {
    expect(isLoggableNotFoundPath('/old-about-page')).toBe(true)
    expect(isLoggableNotFoundPath('/blog/missing-post/')).toBe(true)
    expect(isLoggableNotFoundPath('/')).toBe(false)
    expect(isLoggableNotFoundPath('/wp-login.php')).toBe(false)
    expect(isLoggableNotFoundPath('/.env')).toBe(false)
    expect(isLoggableNotFoundPath('/favicon.ico')).toBe(false)
    expect(isLoggableNotFoundPath('/api/v1/unknown')).toBe(false)
  })
})

describe('SEO audit internal & menu link checks', () => {
  it('extracts internal links from TipTap and Canvas content', () => {
    const tipTap = {
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Contact', marks: [{ type: 'link', attrs: { href: '/Contact-Us/?ref=1#top' } }] },
          { type: 'text', text: 'External', marks: [{ type: 'link', attrs: { href: 'https://example.org' } }] },
        ],
      }],
    }
    expect(extractInternalLinks(tipTap)).toEqual(['/contact-us'])

    const canvas = {
      type: 'canvas',
      blocks: [
        { id: '1', type: 'canvas-hero', props: { ctaUrl: '/pricing', imageUrl: '/uploads/hero.png', body: '<a href="/missing-page">Read</a>' } },
      ],
    }
    expect(extractInternalLinks(canvas).sort()).toEqual(['/missing-page', '/pricing'])
  })

  it('flags broken internal links and broken menu links', () => {
    const audit = buildSeoAudit(
      [{
        id: 'p1',
        title: 'Home',
        path: '/',
        typeName: 'Page',
        isPublic: true,
        seoTitle: null,
        description: 'A long enough meta description for the home page to pass checks.',
        hasOwnDescription: true,
        ogImage: 'https://example.com/og.png',
        noindex: false,
        canonicalUrl: null,
        internalLinks: ['/about', '/blog', '/gone-page'],
      }],
      baseSeo,
      {
        truncated: false,
        validPaths: new Set(['/', '/about']),
        brokenMenuLinks: [{ menuName: 'Header', label: 'Old Pricing', url: '/old-pricing' }],
      },
    )

    expect(audit.items).toHaveLength(1)
    expect(audit.items[0]!.issues.some(i => i.code === 'broken_internal_link' && i.message.includes('/gone-page'))).toBe(true)
    expect(audit.site.find(s => s.id === 'menu_links')).toMatchObject({ severity: 'warning' })
  })
})
