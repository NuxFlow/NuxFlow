import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedMedia, seedSite, seedSetting } from '../helpers/seed'
import handler from '../../server/api/public/site.get'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const SITE = 'site-public-site-01'

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'publicsite.localhost', name: 'Audit Test Site' })
})

afterAll(teardownTestDb)

type HandlerFn = (e: H3Event) => Promise<unknown>

function mkEvent() {
  return createMockEvent({ siteId: SITE }) as unknown as H3Event
}

interface SiteResponse {
  name: string
  domain: string
  showHeader: boolean
  showColorToggle: boolean
  faviconUrl: string | null
  logoUrl: string | null
  footerMode: string
  headerBlockId: string | null
  footerBlockId: string | null
}

describe('GET /api/public/site', () => {
  it('returns site name and domain', async () => {
    const result = await (handler as HandlerFn)(mkEvent()) as SiteResponse
    expect(result.name).toBe('Audit Test Site')
    expect(result.domain).toBe('publicsite.localhost')
  })

  it('returns showHeader: true by default (no setting)', async () => {
    const result = await (handler as HandlerFn)(mkEvent()) as SiteResponse
    expect(result.showHeader).toBe(true)
  })

  it('returns footerMode: always by default, and the saved choice', async () => {
    expect((await (handler as HandlerFn)(mkEvent()) as SiteResponse).footerMode).toBe('always')

    const db = getCurrentTestDb()
    const footerSite = 'site-footer-mode'
    await seedSite(db, { id: footerSite, domain: 'footer-mode.localhost' })
    await seedSetting(db, footerSite, 'frontend.footer_mode', 'auto')
    const result = await (handler as HandlerFn)(createMockEvent({ siteId: footerSite }) as unknown as H3Event) as SiteResponse
    expect(result.footerMode).toBe('auto')
  })

  it('returns showColorToggle: true by default (no setting)', async () => {
    const result = await (handler as HandlerFn)(mkEvent()) as SiteResponse
    expect(result.showColorToggle).toBe(true)
  })

  it('returns logoUrl: null when appearance.logo_url is not set', async () => {
    const result = await (handler as HandlerFn)(mkEvent()) as SiteResponse
    expect(result.logoUrl).toBeNull()
  })

  it('returns faviconUrl: null when appearance.favicon_url is not set', async () => {
    const result = await (handler as HandlerFn)(mkEvent()) as SiteResponse
    expect(result.faviconUrl).toBeNull()
  })

  it('returns logoUrl when appearance.logo_url is set', async () => {
    const logoSite = `site-logo-${Date.now()}`
    const db = getCurrentTestDb()
    await seedSite(db, { id: logoSite, domain: `logo-${Date.now()}.localhost`, name: 'Logo Site' })
    await seedSetting(db, logoSite, 'appearance.logo_url', 'https://cdn.example.com/logo.svg')

    const event = createMockEvent({ siteId: logoSite }) as unknown as H3Event
    const result = await (handler as HandlerFn)(event) as SiteResponse
    expect(result.logoUrl).toBe('https://cdn.example.com/logo.svg')
  })

  it('describes the default share image from its library row (og:image width/height/alt)', async () => {
    const shareSite = `site-share-${Date.now()}`
    const db = getCurrentTestDb()
    await seedSite(db, { id: shareSite, domain: `share-${Date.now()}.localhost`, name: 'Share Site' })
    await seedSetting(db, shareSite, 'seo.og_image', 'https://cdn.example.com/share.png')
    await seedMedia(db, shareSite, { url: 'https://cdn.example.com/share.png', width: 1200, height: 630, altText: 'Our shop front' })
    // Another site's row for the same address is never used.
    await seedMedia(db, SITE, { url: 'https://cdn.example.com/share.png', width: 1, height: 1, altText: 'Not ours' })

    const result = await (handler as HandlerFn)(createMockEvent({ siteId: shareSite }) as unknown as H3Event) as { seo: Record<string, unknown> }
    expect(result.seo).toMatchObject({ ogImage: 'https://cdn.example.com/share.png', ogImageWidth: 1200, ogImageHeight: 630, ogImageAlt: 'Our shop front' })

    const plain = await (handler as HandlerFn)(mkEvent()) as { seo: Record<string, unknown> }
    expect(plain.seo).toMatchObject({ ogImageWidth: null, ogImageHeight: null, ogImageAlt: null })
  })

  it('returns faviconUrl when appearance.favicon_url is set', async () => {
    const faviconSite = `site-favicon-${Date.now()}`
    const db = getCurrentTestDb()
    await seedSite(db, { id: faviconSite, domain: `favicon-${Date.now()}.localhost`, name: 'Favicon Site' })
    await seedSetting(db, faviconSite, 'appearance.favicon_url', 'https://cdn.example.com/favicon.png')

    const event = createMockEvent({ siteId: faviconSite }) as unknown as H3Event
    const result = await (handler as HandlerFn)(event) as SiteResponse
    expect(result.faviconUrl).toBe('https://cdn.example.com/favicon.png')
  })

  it('returns headerBlockId/footerBlockId: null when unset (built-in chrome renders)', async () => {
    const result = await (handler as HandlerFn)(mkEvent()) as SiteResponse
    expect(result.headerBlockId).toBeNull()
    expect(result.footerBlockId).toBeNull()
  })

  it('returns headerBlockId/footerBlockId when a plugin has been designated to own layout regions', async () => {
    const layoutSite = `site-layout-${Date.now()}`
    const db = getCurrentTestDb()
    await seedSite(db, { id: layoutSite, domain: `layout-${Date.now()}.localhost`, name: 'Layout Site' })
    await seedSetting(db, layoutSite, 'layout.header_block', 'my-theme/header')
    await seedSetting(db, layoutSite, 'layout.footer_block', 'my-theme/footer')

    const event = createMockEvent({ siteId: layoutSite }) as unknown as H3Event
    const result = await (handler as HandlerFn)(event) as SiteResponse
    expect(result.headerBlockId).toBe('my-theme/header')
    expect(result.footerBlockId).toBe('my-theme/footer')
  })

  it('returns reading and branding/footer settings with sensible defaults', async () => {
    const brandSite = `site-brand-${Date.now()}`
    const db = getCurrentTestDb()
    await seedSite(db, { id: brandSite, domain: `brand-${Date.now()}.localhost`, name: 'Brand Site' })
    await seedSetting(db, brandSite, 'site.tagline', 'Fast edge publishing')
    await seedSetting(db, brandSite, 'blog.title', 'Journal')
    await seedSetting(db, brandSite, 'blog.posts_per_page', 15)
    await seedSetting(db, brandSite, 'site.date_format', 'iso')
    await seedSetting(db, brandSite, 'site.week_starts_on', 0)
    await seedSetting(db, brandSite, 'appearance.logo_dark_url', 'https://cdn.example.com/logo-dark.svg')
    await seedSetting(db, brandSite, 'appearance.logo_alt', 'Brand mark')
    await seedSetting(db, brandSite, 'appearance.footer_text', '© 2026 Brand Corp')
    await seedSetting(db, brandSite, 'appearance.show_footer_social', false)

    const event = createMockEvent({ siteId: brandSite }) as unknown as H3Event
    const result = await (handler as HandlerFn)(event) as Record<string, unknown>
    expect(result.tagline).toBe('Fast edge publishing')
    expect(result.blogTitle).toBe('Journal')
    expect(result.postsPerPage).toBe(15)
    expect(result.dateFormat).toBe('iso')
    expect(result.weekStartsOn).toBe(0)
    expect(result.logoDarkUrl).toBe('https://cdn.example.com/logo-dark.svg')
    expect(result.logoAlt).toBe('Brand mark')
    expect(result.footerText).toBe('© 2026 Brand Corp')
    expect(result.showFooterSocial).toBe(false)
  })

  it('throws 404 when siteId is missing from context', async () => {
    const event = createMockEvent({ siteId: undefined as unknown as string }) as unknown as H3Event
    ;(event as unknown as { context: { siteId: string | null } }).context.siteId = null
    await expect((handler as HandlerFn)(event)).rejects.toMatchObject({ statusCode: 404 })
  })

  it('throws 404 for an unknown siteId', async () => {
    const event = createMockEvent({ siteId: 'nonexistent-site-id' }) as unknown as H3Event
    await expect((handler as HandlerFn)(event)).rejects.toMatchObject({ statusCode: 404 })
  })
})
