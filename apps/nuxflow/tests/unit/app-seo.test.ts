import { describe, it, expect } from 'vitest'
import { absolutize, buildPageJsonLd, extractFaqItems, localePath, ogLocale, robotsWithImagePreview, shownUpdatedDate, toIsoDate } from '../../app/utils/seo'
import { seoFormFromSettings, seoFormToSettings } from '../../app/utils/seo-admin'
import { buildSeoAudit, type AuditItemInput } from '../../server/utils/seo-audit'
import { parseSeoSettings } from '../../server/utils/seo'
import { extractImageUrls, looksLikeImageUrl } from '../../server/utils/sitemap-entries'

const site = { name: 'Acme', base: 'https://acme.test', logoUrl: 'https://acme.test/logo.png' }

describe('app seo helpers', () => {
  it('toIsoDate converts SQLite timestamps', () => {
    expect(toIsoDate('2026-01-02 03:04:05')).toBe('2026-01-02T03:04:05Z')
    expect(toIsoDate(undefined)).toBeUndefined()
  })

  it('absolutize resolves site-relative URLs and drops data: URIs', () => {
    expect(absolutize('/_nuxflow/media/a.png', 'https://acme.test/')).toBe('https://acme.test/_nuxflow/media/a.png')
    expect(absolutize('https://cdn.test/a.png', 'https://acme.test')).toBe('https://cdn.test/a.png')
    expect(absolutize('data:image/png;base64,AA', 'https://acme.test')).toBeUndefined()
  })

  it('localePath matches the server\'s public paths (no trailing slash for a translated homepage)', () => {
    expect(localePath('en', 'about', 'en')).toBe('/about')
    expect(localePath('en', 'home', 'en')).toBe('/')
    expect(localePath('es', 'about', 'en')).toBe('/es/about')
    expect(localePath('es', 'home', 'en')).toBe('/es')
  })

  it('ogLocale converts region separators', () => {
    expect(ogLocale('zh-CN')).toBe('zh_CN')
    expect(ogLocale(null)).toBeUndefined()
  })

  it('extractFaqItems reads accordion Q&As, including nested ones, and skips incomplete pairs', () => {
    const content = {
      type: 'canvas',
      blocks: [
        { type: 'canvas-accordion', props: { itemsJson: '[{"question":"Q1","answer":"A1"},{"question":"No answer","answer":""}]' } },
        { type: 'canvas-columns', props: {}, children: { col1: [{ type: 'canvas-accordion', props: { itemsJson: [{ question: 'Q2', answer: 'A2' }] } }] } },
        { type: 'canvas-accordion', props: { itemsJson: 'not json' } },
      ],
    }
    expect(extractFaqItems(content)).toEqual([{ question: 'Q1', answer: 'A1' }, { question: 'Q2', answer: 'A2' }])
    expect(extractFaqItems({ type: 'doc', content: [] })).toEqual([])
  })
})

describe('shownUpdatedDate', () => {
  it('shows an update only when it came a day or more after publishing', () => {
    expect(shownUpdatedDate('2026-01-02 09:00:00', '2026-01-02 17:00:00')).toBeUndefined()
    expect(shownUpdatedDate('2026-01-02 09:00:00', '2026-01-03 09:00:00')).toBe('2026-01-03T09:00:00Z')
    expect(shownUpdatedDate('2026-01-02T09:00:00.000Z', '2026-03-01 10:00:00')).toBe('2026-03-01T10:00:00Z')
    expect(shownUpdatedDate(null, '2026-03-01 10:00:00')).toBeUndefined()
    expect(shownUpdatedDate('2026-01-02 09:00:00', null)).toBeUndefined()
  })
})

describe('buildPageJsonLd', () => {
  it('uses BlogPosting for posts, with ISO dates, author, publisher logo, and a Blog breadcrumb', () => {
    const [post, crumbs] = buildPageJsonLd({
      title: 'Hello',
      url: 'https://acme.test/hello',
      publishedAt: '2026-01-02 03:04:05',
      updatedAt: '2026-01-03 03:04:05',
      author: { name: 'Jane', image: null },
      type: { slug: 'post', name: 'Post' },
    }, site)
    expect(post!['@type']).toBe('BlogPosting')
    expect(post!.datePublished).toBe('2026-01-02T03:04:05Z')
    expect(post!.dateModified).toBe('2026-01-03T03:04:05Z')
    expect(post!.author).toEqual({ '@type': 'Person', name: 'Jane' })
    expect((post!.publisher as { logo: { url: string } }).logo.url).toBe('https://acme.test/logo.png')
    expect(crumbs!['@type']).toBe('BreadcrumbList')
    expect((crumbs!.itemListElement as { name: string }[]).map(c => c.name)).toEqual(['Acme', 'Blog', 'Hello'])
  })

  it('gives a single-variant product one Offer with its SKU and delivery costs', () => {
    const [prod] = buildPageJsonLd({
      title: 'Mug',
      url: 'https://acme.test/mug',
      type: { slug: 'product', name: 'Product' },
      product: {
        currency: 'GBP',
        variants: [{ id: 'v1', sku: 'MUG-1', label: '', priceMinor: 1200, amount: '12.00', available: true }],
        shippingRates: [{ amount: '0.00', countries: ['GB'] }, { amount: '15.00', countries: ['US', 'IE'] }],
      },
    }, site)
    expect(prod!['@type']).toBe('Product')
    expect(prod!.sku).toBe('MUG-1')
    const offer = prod!.offers as Record<string, unknown>
    expect(offer).toMatchObject({ '@type': 'Offer', sku: 'MUG-1', price: '12.00', priceCurrency: 'GBP', url: 'https://acme.test/mug' })
    expect(offer.shippingDetails).toEqual([
      { '@type': 'OfferShippingDetails', shippingRate: { '@type': 'MonetaryAmount', value: '0.00', currency: 'GBP' }, shippingDestination: [{ '@type': 'DefinedRegion', addressCountry: 'GB' }] },
      { '@type': 'OfferShippingDetails', shippingRate: { '@type': 'MonetaryAmount', value: '15.00', currency: 'GBP' }, shippingDestination: [{ '@type': 'DefinedRegion', addressCountry: 'US' }, { '@type': 'DefinedRegion', addressCountry: 'IE' }] },
    ])
  })

  it('gives a product with variants an AggregateOffer with a url and one offer per variant', () => {
    const [prod] = buildPageJsonLd({
      title: 'Shirt',
      url: 'https://acme.test/shirt',
      type: { slug: 'product', name: 'Product' },
      product: {
        currency: 'GBP',
        variants: [
          { id: 'l', sku: 'SH-L', label: 'Large', priceMinor: 2500, amount: '25.00', available: false },
          { id: 's', sku: null, label: 'Small', priceMinor: 2000, amount: '20.00', available: true },
        ],
      },
    }, site)
    expect(prod!.sku).toBeUndefined()
    const agg = prod!.offers as Record<string, unknown>
    expect(agg).toMatchObject({ '@type': 'AggregateOffer', lowPrice: '20.00', highPrice: '25.00', offerCount: 2, url: 'https://acme.test/shirt', availability: 'https://schema.org/InStock' })
    const offers = agg.offers as Record<string, unknown>[]
    expect(offers.map(o => [o.name, o.sku, o.availability])).toEqual([
      ['Large', 'SH-L', 'https://schema.org/OutOfStock'],
      ['Small', undefined, 'https://schema.org/InStock'],
    ])
    expect(offers[0]!.shippingDetails).toBeUndefined()
  })

  it('uses WebPage for ordinary pages and omits the breadcrumb on the homepage', () => {
    const out = buildPageJsonLd({ title: 'Home', url: 'https://acme.test/', isHome: true, type: { slug: 'page', name: 'Page' } }, site)
    expect(out.map(o => o['@type'])).toEqual(['WebPage'])
  })

  it('uses Event for events, with place or online location', () => {
    const [inPerson] = buildPageJsonLd({
      title: 'Meetup',
      url: 'https://acme.test/meetup',
      type: { slug: 'event', name: 'Event' },
      event: { startAt: '2026-10-01T18:00:00.000Z', endAt: '2026-10-01T20:00:00.000Z', location: 'Town Hall' },
    }, site)
    expect(inPerson!['@type']).toBe('Event')
    expect(inPerson!.location).toEqual({ '@type': 'Place', name: 'Town Hall', address: 'Town Hall' })
    expect(inPerson!.eventAttendanceMode).toBe('https://schema.org/OfflineEventAttendanceMode')

    const [online] = buildPageJsonLd({
      title: 'Webinar',
      url: 'https://acme.test/webinar',
      type: { slug: 'event', name: 'Event' },
      event: { startAt: '2026-10-01', allDay: true, url: 'https://meet.test/x' },
    }, site)
    expect(online!.startDate).toBe('2026-10-01')
    expect(online!.location).toEqual({ '@type': 'VirtualLocation', url: 'https://meet.test/x' })
    expect(online!.offers).toBeUndefined()

    const [paid] = buildPageJsonLd({
      title: 'Workshop',
      url: 'https://acme.test/workshop',
      type: { slug: 'event', name: 'Event' },
      event: { startAt: '2026-10-01T18:00:00.000Z', location: 'Studio', price: 12.5, currency: 'gbp' },
    }, site)
    expect(paid!.offers).toEqual({ '@type': 'Offer', price: '12.50', priceCurrency: 'GBP', url: 'https://acme.test/workshop' })
  })

  it('lists each upcoming date of a repeating event as its own Event', () => {
    const events = buildPageJsonLd({
      title: 'Yoga',
      url: 'https://acme.test/yoga',
      type: { slug: 'event', name: 'Event' },
      event: {
        startAt: '2026-12-07T09:00:00.000Z',
        location: 'Studio',
        upcoming: [
          { startAt: '2026-12-07T09:00:00.000Z', endAt: '2026-12-07T10:00:00.000Z' },
          { startAt: '2026-12-14T09:00:00.000Z', endAt: '2026-12-14T10:00:00.000Z' },
        ],
      },
    }, site).filter(o => o['@type'] === 'Event')
    expect(events.map(e => e.startDate)).toEqual(['2026-12-07T09:00:00.000Z', '2026-12-14T09:00:00.000Z'])
    expect(events[1]!.endDate).toBe('2026-12-14T10:00:00.000Z')
  })

  it('gives a free event taking bookings a zero-price offer', () => {
    const [free] = buildPageJsonLd({
      title: 'Open day',
      url: 'https://acme.test/open-day',
      type: { slug: 'event', name: 'Event' },
      event: { startAt: '2026-10-01T18:00:00.000Z', location: 'Hall', rsvp: true, currency: 'gbp' },
    }, site)
    expect(free!.isAccessibleForFree).toBe(true)
    expect(free!.offers).toEqual({ '@type': 'Offer', price: '0', priceCurrency: 'GBP', availability: 'https://schema.org/InStock', url: 'https://acme.test/open-day' })
  })

  it("links an article's author to their page on the site and their own website", () => {
    const [post] = buildPageJsonLd({
      title: 'Hello',
      url: 'https://acme.test/hello',
      type: { slug: 'post', name: 'Post' },
      author: { id: 'u1', name: 'Ada', image: null, website: 'https://ada.example' },
    }, site)
    expect(post!.author).toEqual({ '@type': 'Person', name: 'Ada', url: 'https://acme.test/author/u1', sameAs: ['https://ada.example'] })

    const [unsafe] = buildPageJsonLd({
      title: 'Hello',
      url: 'https://acme.test/hello',
      type: { slug: 'post', name: 'Post' },
      author: { name: 'Bob', image: null, website: 'javascript:alert(1)' },
    }, site)
    expect(unsafe!.author).toEqual({ '@type': 'Person', name: 'Bob' })
  })

  it('marks cancelled and postponed events in eventStatus', () => {
    const status = (s?: 'scheduled' | 'postponed' | 'cancelled') => buildPageJsonLd({
      title: 'Gig',
      url: 'https://acme.test/gig',
      type: { slug: 'event', name: 'Event' },
      event: { startAt: '2026-10-01T18:00:00.000Z', location: 'Hall', status: s },
    }, site)[0]!.eventStatus
    expect(status('cancelled')).toBe('https://schema.org/EventCancelled')
    expect(status('postponed')).toBe('https://schema.org/EventPostponed')
    expect(status('scheduled')).toBe('https://schema.org/EventScheduled')
    expect(status()).toBe('https://schema.org/EventScheduled')
  })

  it('adds FAQPage when the page has accordion Q&As, and never emits undefined keys', () => {
    const out = buildPageJsonLd({
      title: 'Help',
      url: 'https://acme.test/help',
      content: { type: 'canvas', blocks: [{ type: 'canvas-accordion', props: { itemsJson: '[{"question":"Q","answer":"A"}]' } }] },
    }, site)
    const faq = out.find(o => o['@type'] === 'FAQPage')!
    expect(faq.mainEntity).toEqual([{ '@type': 'Question', name: 'Q', acceptedAnswer: { '@type': 'Answer', text: 'A' } }])
    expect(JSON.stringify(out)).not.toContain('undefined')
    expect(Object.keys(out[0]!)).not.toContain('description')
  })

  it('honours explicit schemaType overrides and includes primary category in BreadcrumbList', () => {
    const out = buildPageJsonLd({
      title: 'Breaking Release',
      description: 'Major update released today.',
      url: 'https://example.com/breaking-release',
      type: { slug: 'post', name: 'Post' },
      schemaType: 'NewsArticle',
      terms: [
        { isHierarchical: true, termName: 'Announcements', path: '/category/announcements' },
        { isHierarchical: false, termName: 'release' },
      ],
    }, { name: 'Example', base: 'https://example.com' })

    expect(out[0]!['@type']).toBe('NewsArticle')
    const crumbs = out.find(s => s['@type'] === 'BreadcrumbList') as { itemListElement: Array<{ position: number; name: string; item: string }> }
    expect(crumbs.itemListElement).toEqual([
      { '@type': 'ListItem', position: 1, name: 'Example', item: 'https://example.com/' },
      { '@type': 'ListItem', position: 2, name: 'Blog', item: 'https://example.com/blog' },
      { '@type': 'ListItem', position: 3, name: 'Announcements', item: 'https://example.com/category/announcements' },
      { '@type': 'ListItem', position: 4, name: 'Breaking Release', item: 'https://example.com/breaking-release' },
    ])

    const aboutOut = buildPageJsonLd({
      title: 'About Us',
      url: 'https://example.com/about',
      type: { slug: 'page', name: 'Page' },
      schemaType: 'AboutPage',
    }, { name: 'Example', base: 'https://example.com' })
    expect(aboutOut[0]!['@type']).toBe('AboutPage')
  })
})

describe('SEO admin form mapping', () => {
  it('round-trips settings through the form, tolerating legacy string booleans', () => {
    const form = seoFormFromSettings({
      'seo.ai_crawlers': 'block-training',
      'seo.llms_enabled': 'false',
      'seo.social_profiles': ['https://a.test', 'https://b.test'],
      'seo.noindex_content_types': ['event'],
    })
    expect(form.aiCrawlers).toBe('block-training')
    expect(form.llmsEnabled).toBe(false)
    expect(form.socialProfiles).toBe('https://a.test\nhttps://b.test')
    const out = seoFormToSettings({ ...form, socialProfiles: ' https://a.test \n\nhttps://c.test' })
    expect(out['seo.social_profiles']).toEqual(['https://a.test', 'https://c.test'])
    expect(out['seo.noindex_content_types']).toEqual(['event'])
    expect(out['seo.llms_enabled']).toBe(false)
    // The IndexNow key is server-generated — never sent back from the form.
    expect(out).not.toHaveProperty('seo.indexnow_key')
    expect(form.thinTermMinItems).toBe(0)
    expect(seoFormFromSettings({ 'seo.thin_term_min_items': 3 }).thinTermMinItems).toBe(3)
    expect(seoFormFromSettings({ 'seo.thin_term_min_items': 500 }).thinTermMinItems).toBe(0)
    expect(seoFormToSettings({ ...form, thinTermMinItems: 2 })['seo.thin_term_min_items']).toBe(2)
    expect(parseSeoSettings({ 'seo.thin_term_min_items': 2 }).thinTermMinItems).toBe(2)
    expect(parseSeoSettings({}).thinTermMinItems).toBe(0)
  })
})

describe('buildSeoAudit', () => {
  const base: AuditItemInput = {
    id: '1', title: 'A page', path: '/a', typeName: 'Page', isPublic: true, seoTitle: null,
    description: 'A perfectly reasonable description that is long enough to pass the check.', hasOwnDescription: true,
    ogImage: 'https://x.test/a.png', noindex: false, canonicalUrl: null,
  }

  it('flags missing, short, and duplicate descriptions and long titles', () => {
    const res = buildSeoAudit([
      { ...base, id: '1', description: null },
      { ...base, id: '2', description: 'Too short' },
      { ...base, id: '3', title: 'Same', description: 'Duplicate description that is definitely long enough here ok.' },
      { ...base, id: '4', title: 'Same', description: 'Duplicate description that is definitely long enough here ok.' },
      { ...base, id: '5', title: 'x'.repeat(70) },
    ], parseSeoSettings({}), { truncated: false })
    const codes = (id: string) => res.items.find(i => i.id === id)?.issues.map(x => x.code) ?? []
    expect(codes('1')).toContain('missing_description')
    expect(codes('2')).toContain('description_too_short')
    expect(codes('3')).toEqual(expect.arrayContaining(['duplicate_title', 'duplicate_description']))
    expect(codes('5')).toContain('title_too_long')
    expect(res.summary.withIssues).toBe(5)
  })

  it('does not audit members-only pages, reports noindex as info, and respects a site default share image', () => {
    const res = buildSeoAudit([
      { ...base, id: 'm', isPublic: false, description: null },
      { ...base, id: 'n', noindex: true, description: null },
      { ...base, id: 'i', title: 'Image page', description: 'A distinct description for the page that relies on the site default image.', ogImage: null },
      { ...base, id: 'd', title: 'Inline page', description: 'Another distinct description, for the page whose image is stored inline.', ogImage: 'data:image/png;base64,AA' },
    ], parseSeoSettings({ 'seo.og_image': 'https://x.test/default.png' }), { truncated: false })
    expect(res.items.find(i => i.id === 'm')).toBeUndefined()
    expect(res.items.find(i => i.id === 'n')!.issues).toEqual([expect.objectContaining({ code: 'noindex', severity: 'info' })])
    expect(res.items.find(i => i.id === 'i')).toBeUndefined()
    expect(res.items.find(i => i.id === 'd')!.issues.map(x => x.code)).toContain('inline_image')
  })

  it('reports site-level gaps', () => {
    const res = buildSeoAudit([], parseSeoSettings({ 'seo.robots': 'noindex' }), { truncated: false })
    expect(res.site.find(c => c.id === 'noindex')?.severity).toBe('error')
    expect(res.site.find(c => c.id === 'description')?.severity).toBe('warning')
    expect(res.site.find(c => c.id === 'link_checks')).toBeUndefined()
  })

  it('warns while the site is still on a workers.dev address, unless a real canonical is set', () => {
    const domainCheck = (domain: string, settings: Record<string, unknown> = {}) =>
      buildSeoAudit([], parseSeoSettings(settings), { truncated: false, siteDomain: domain }).site.find(c => c.id === 'domain')
    expect(domainCheck('nuxflow.acct.workers.dev')).toMatchObject({ severity: 'warning', message: expect.stringContaining('nuxflow.acct.workers.dev') })
    expect(domainCheck('example.com')).toBeUndefined()
    expect(domainCheck('nuxflow.acct.workers.dev', { 'seo.canonical_url': 'https://example.com' })).toBeUndefined()
    expect(domainCheck('nuxflow.acct.workers.dev', { 'seo.canonical_url': 'https://other.acct.workers.dev' })).toBeDefined()
  })

  it('sends the browser only what the Audit tab shows, not the page text it checked', () => {
    const res = buildSeoAudit([
      { ...base, description: null, bodyText: 'word '.repeat(5000), internalLinks: ['/x'], imageUrls: ['/i.png'], wordCount: 5000 },
    ], parseSeoSettings({}), { truncated: false })
    expect(Object.keys(res.items[0]!).sort()).toEqual(['id', 'issues', 'path', 'title', 'typeName'])
  })

  it('says when a big site’s link checks were skipped', () => {
    const res = buildSeoAudit([base], parseSeoSettings({}), { truncated: true })
    expect(res.summary.truncated).toBe(true)
    expect(res.site.find(c => c.id === 'link_checks')).toMatchObject({ severity: 'info', message: expect.stringContaining('newest 1') })
  })
})

describe('image URL extraction (image sitemap)', () => {
  it('recognizes image URLs by extension or known media path', () => {
    expect(looksLikeImageUrl('https://cdn.test/a.JPG?w=100')).toBe(true)
    expect(looksLikeImageUrl('/_nuxflow/media/site/01ABC')).toBe(true)
    expect(looksLikeImageUrl('https://imagedelivery.net/x/y/public')).toBe(true)
    expect(looksLikeImageUrl('https://cdn.test/doc.pdf')).toBe(false)
    expect(looksLikeImageUrl('//cdn.test/a.png')).toBe(false)
    expect(looksLikeImageUrl('i-lucide-image')).toBe(false)
  })

  it('walks TipTap, Canvas props, gallery JSON strings, and rich-text HTML', () => {
    const urls = extractImageUrls({
      type: 'canvas',
      blocks: [
        { props: { src: { url: 'https://cdn.test/1.png' } } },
        { props: { images: '[{"url":"https://cdn.test/2.webp","alt":"x"}]' } },
        { props: { content: '<p><img alt="a" src="https://cdn.test/3.jpg"> <img src=\'/4.gif\'></p>' } },
        { props: { logoIcon: 'i-lucide-star', ctaUrl: '/contact' } },
      ],
    })
    expect(urls.sort()).toEqual(['/4.gif', 'https://cdn.test/1.png', 'https://cdn.test/2.webp', 'https://cdn.test/3.jpg'])
  })

  it('caps the number of images returned', () => {
    const content = { images: Array.from({ length: 20 }, (_, i) => ({ url: `https://cdn.test/${i}.png` })) }
    expect(extractImageUrls(content, 5)).toHaveLength(5)
  })
})

describe('robotsWithImagePreview', () => {
  it('lets indexable pages show large image previews', () => {
    expect(robotsWithImagePreview(null)).toBe('max-image-preview:large')
    expect(robotsWithImagePreview('')).toBe('max-image-preview:large')
    expect(robotsWithImagePreview('index,follow')).toBe('index,follow, max-image-preview:large')
    expect(robotsWithImagePreview('index,nofollow')).toBe('index,nofollow, max-image-preview:large')
  })
  it('leaves noindexed pages and an explicit preview rule alone', () => {
    expect(robotsWithImagePreview('noindex,follow')).toBe('noindex,follow')
    expect(robotsWithImagePreview('noindex,nofollow')).toBe('noindex,nofollow')
    expect(robotsWithImagePreview('index, max-image-preview:standard')).toBe('index, max-image-preview:standard')
  })
})
