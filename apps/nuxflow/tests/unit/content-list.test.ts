import { describe, expect, it } from 'vitest'
import { contentStatusColor, productPriceLabel, trashDaysLeft, trashRedirectProblem, viewsForRow } from '../../app/utils/content-list'
import { TRASH_DAYS } from '../../shared/lib/content-trash'

describe('contentStatusColor', () => {
  it('colours each status, neutral for anything unknown', () => {
    expect(contentStatusColor('published')).toBe('success')
    expect(contentStatusColor('scheduled')).toBe('info')
    expect(contentStatusColor('trashed')).toBe('error')
    expect(contentStatusColor('something-else')).toBe('neutral')
  })
})

describe('productPriceLabel', () => {
  it('shows a dash with no price', () => {
    expect(productPriceLabel({ priceMinMinor: null, priceMaxMinor: null, currency: 'GBP' })).toBe('—')
  })
  it('shows one price, or a range when the variants differ', () => {
    const one = productPriceLabel({ priceMinMinor: 1000, priceMaxMinor: 1000, currency: 'GBP' })
    expect(one).toContain('10')
    expect(one).not.toContain('–')
    const range = productPriceLabel({ priceMinMinor: 1000, priceMaxMinor: 2500, currency: 'GBP' })
    expect(range).toContain(' – ')
    expect(range).toContain('25')
  })
})

describe('trashDaysLeft', () => {
  it('is null for an item not in the Trash', () => {
    expect(trashDaysLeft({ trashedAt: null })).toBeNull()
  })
  it('counts down from TRASH_DAYS and never goes below 0', () => {
    const now = Date.parse('2026-12-21T12:00:00Z')
    expect(trashDaysLeft({ trashedAt: '2026-12-21T12:00:00Z' }, now)).toBe(TRASH_DAYS)
    expect(trashDaysLeft({ trashedAt: '2026-12-20T12:00:00Z' }, now)).toBe(TRASH_DAYS - 1)
    expect(trashDaysLeft({ trashedAt: '2025-01-01T00:00:00Z' }, now)).toBe(0)
  })
})

describe('viewsForRow', () => {
  const views = { '/about': 5, '/blog/hello': 7, '/events/fair': 3, '/': 9, '/shop/x': 4 }
  it('uses the row\'s own path when it has one', () => {
    expect(viewsForRow({ path: '/shop/x', slug: 'x', typeSlug: 'product' }, views, 'all')).toBe(4)
    expect(viewsForRow({ path: '/missing', slug: 'about', typeSlug: 'page' }, views, 'all')).toBe(0)
  })
  it('otherwise tries the addresses it could have had', () => {
    expect(viewsForRow({ path: undefined, slug: 'about', typeSlug: 'page' }, views, 'all')).toBe(5)
    expect(viewsForRow({ path: undefined, slug: 'hello', typeSlug: null }, views, 'post')).toBe(7)
    expect(viewsForRow({ path: undefined, slug: 'fair', typeSlug: 'event' }, views, 'all')).toBe(3)
    expect(viewsForRow({ path: undefined, slug: 'home', typeSlug: 'page' }, views, 'all')).toBe(9)
    expect(viewsForRow({ path: undefined, slug: 'nothing', typeSlug: 'page' }, views, 'all')).toBe(0)
  })
})

describe('trashRedirectProblem', () => {
  it('needs an address', () => {
    expect(trashRedirectProblem('  ')).toBe('Enter the address to send visitors to.')
  })
  it('takes a site path or an http(s) address', () => {
    expect(trashRedirectProblem('/new-page')).toBeNull()
    expect(trashRedirectProblem(' https://example.com/x ')).toBeNull()
  })
  it('refuses anything else, including protocol-relative addresses', () => {
    expect(trashRedirectProblem('//evil.example')).toMatch(/^Start with/)
    expect(trashRedirectProblem('new-page')).toMatch(/^Start with/)
    expect(trashRedirectProblem('javascript:alert(1)')).toMatch(/^Start with/)
  })
})
