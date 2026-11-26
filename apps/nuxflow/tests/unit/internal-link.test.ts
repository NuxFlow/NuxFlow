import { describe, it, expect } from 'vitest'
import { resolveInternalLink } from '../../app/utils/internal-link'

const ORIGIN = 'https://example.com'

describe('resolveInternalLink', () => {
  it('resolves relative and same-origin page paths', () => {
    expect(resolveInternalLink('/about', ORIGIN)).toBe('/about')
    expect(resolveInternalLink('/blog/hello?ref=nav#top', ORIGIN)).toBe('/blog/hello?ref=nav#top')
    expect(resolveInternalLink('https://example.com/pricing', ORIGIN)).toBe('/pricing')
  })

  it('returns null for external origins, hash-only links, and non-http schemes', () => {
    expect(resolveInternalLink('https://other.example.com/about', ORIGIN)).toBeNull()
    expect(resolveInternalLink('#section-1', ORIGIN)).toBeNull()
    expect(resolveInternalLink('mailto:hi@example.com', ORIGIN)).toBeNull()
    expect(resolveInternalLink('tel:+441234567890', ORIGIN)).toBeNull()
    expect(resolveInternalLink('', ORIGIN)).toBeNull()
    expect(resolveInternalLink(null, ORIGIN)).toBeNull()
  })

  it('returns null for server-only endpoints, feeds, and direct file downloads', () => {
    expect(resolveInternalLink('/api/v1/posts', ORIGIN)).toBeNull()
    expect(resolveInternalLink('/_nuxflow/auth/start', ORIGIN)).toBeNull()
    expect(resolveInternalLink('/rss.xml', ORIGIN)).toBeNull()
    expect(resolveInternalLink('/sitemap.xml', ORIGIN)).toBeNull()
    expect(resolveInternalLink('/files/brochure.pdf', ORIGIN)).toBeNull()
    expect(resolveInternalLink('/events/party.ics', ORIGIN)).toBeNull()
  })
})
