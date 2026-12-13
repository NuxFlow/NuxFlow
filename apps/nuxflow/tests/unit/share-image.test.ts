import { describe, it, expect } from 'vitest'
import { fallbackFontsFor, logoDrawSize, shareImageDescription, shareImageLayout, shareImagePath, shareImageVersion, titleFontSize, type ShareImageNode } from '../../shared/lib/share-image'
import { buildSeoAudit, type AuditItemInput } from '../../server/utils/seo-audit'
import { parseSeoSettings } from '../../server/utils/seo'

const look = { title: 'Ten things about sourdough', siteName: 'Bakery', host: 'bakery.example', accent: '#FF5500', dark: false, font: 'Inter' }

function texts(node: ShareImageNode | string): string[] {
  if (typeof node === 'string') return [node]
  const kids = node.props.children
  if (kids === undefined) return []
  return (Array.isArray(kids) ? kids : [kids]).flatMap(texts)
}
function styles(node: ShareImageNode | string): Record<string, string | number>[] {
  if (typeof node === 'string') return []
  const kids = node.props.children
  return [node.props.style ?? {}, ...(kids === undefined ? [] : (Array.isArray(kids) ? kids : [kids]).flatMap(styles))]
}

describe('automatic share images (SEO audit C3)', () => {
  it('gives each title its own stable address', () => {
    expect(shareImageVersion('A')).toBe(shareImageVersion('A'))
    expect(shareImageVersion('A')).not.toBe(shareImageVersion('B'))
    expect(shareImagePath('01ABC', 'A')).toBe(`/_nuxflow/og/01ABC.png?v=${shareImageVersion('A')}`)
    expect(shareImageVersion('A')).toMatch(/^[0-9a-z]{1,13}$/)
  })

  it('shows the site name, title and address in the accent colour', () => {
    const node = shareImageLayout(look)
    expect(texts(node)).toEqual(['Bakery', 'Ten things about sourdough', 'bakery.example'])
    expect(styles(node).some(s => s.backgroundColor === '#FF5500')).toBe(true)
  })

  it('falls back to indigo for a colour that is not #rrggbb, and darkens for dark sites', () => {
    const node = shareImageLayout({ ...look, accent: 'red; x', dark: true })
    expect(styles(node).some(s => s.backgroundColor === '#4F46E5')).toBe(true)
    expect(styles(node)[0]!.backgroundColor).toBe('#0B1120')
  })

  it('shrinks long titles and cuts very long ones', () => {
    expect(titleFontSize('Short')).toBeGreaterThan(titleFontSize('x'.repeat(100)))
    const long = texts(shareImageLayout({ ...look, title: 'word '.repeat(80) }))[1]!
    expect([...long].length).toBeLessThanOrEqual(160)
    expect(long.endsWith('…')).toBe(true)
  })

  it('adds a description line under the title, and gives it its own address', () => {
    expect(texts(shareImageLayout({ ...look, description: 'Slow-proved loaves.' }))).toEqual(['Bakery', 'Ten things about sourdough', 'Slow-proved loaves.', 'bakery.example'])
    expect(shareImageVersion('A', 'one')).not.toBe(shareImageVersion('A', 'two'))
    expect(shareImageVersion('A', '')).toBe(shareImageVersion('A'))
    expect(shareImagePath('01ABC', 'A', 'one')).toBe(`/_nuxflow/og/01ABC.png?v=${shareImageVersion('A', 'one')}`)
  })

  it('picks the share description, then SEO description, then excerpt, as one short line', () => {
    expect(shareImageDescription({ socialDescription: ' Share ', seoDescription: 'Seo', excerpt: 'Ex' })).toBe('Share')
    expect(shareImageDescription({ socialDescription: 42, seoDescription: '', excerpt: 'Two\n  lines' })).toBe('Two lines')
    expect(shareImageDescription({})).toBe('')
    const long = shareImageDescription({ excerpt: 'word '.repeat(60) })
    expect([...long].length).toBeLessThanOrEqual(140)
    expect(long.endsWith('…')).toBe(true)
  })

  it('shows the logo instead of the site name, at a fixed height and a capped width', () => {
    const node = shareImageLayout({ ...look, logo: { src: 'data:image/png;base64,AA==', width: 300, height: 100 } })
    expect(texts(node)).not.toContain('Bakery')
    expect(logoDrawSize(300, 100)).toEqual({ width: 192, height: 64 })
    expect(logoDrawSize(2000, 100)!.width).toBeLessThanOrEqual(560)
  })

  it('adds fonts for the scripts a title uses', () => {
    expect(fallbackFontsFor('Hello')).toEqual(['Noto Sans'])
    expect(fallbackFontsFor('東京のパン屋')).toContain('Noto Sans JP')
    expect(fallbackFontsFor('서울')).toContain('Noto Sans KR')
    expect(fallbackFontsFor('مرحبا')).toContain('Noto Sans Arabic')
  })

  it('stops the audit asking for a share image on pages that get one drawn, but not the homepage', () => {
    const item = (over: Partial<AuditItemInput>): AuditItemInput => ({
      id: 'i', title: 'A page', path: '/a-page', typeName: 'Page', isPublic: true, seoTitle: null,
      description: 'A description that is long enough to pass the length checks of the audit.', hasOwnDescription: true,
      ogImage: null, noindex: false, canonicalUrl: null, ...over,
    })
    const codes = (seo: Record<string, unknown>, i: AuditItemInput) =>
      buildSeoAudit([i], parseSeoSettings(seo), { truncated: false }).items.flatMap(x => x.issues.map(y => y.code))
    expect(codes({}, item({}))).not.toContain('missing_image')
    expect(codes({}, item({ id: 'h', path: '/' }))).toContain('missing_image')
    expect(codes({ 'seo.auto_share_images': false }, item({}))).toContain('missing_image')
  })
})
