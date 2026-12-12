/**
 * Integration tests for the two Nitro render:html plugins that write into every SSR
 * page, plus the theme CSS KV layer they read from:
 *   server/plugins/site-settings-resolver.ts  — colour mode, primary colour, fonts, and
 *                                               consent-gated custom head/body HTML
 *   server/plugins/theme-resolver.ts          — active/preview/customizer theme CSS
 *   server/utils/cf-theme-kv.ts               — versioned keys, legacy fallback, sanitize
 *
 * Both plugins inject raw strings into the document, so the focus is on what can and
 * cannot reach the page: colour/font allowlists, CSS sanitization, admin exclusion,
 * cross-site preview isolation, and GDPR consent gating.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedSetting } from '../helpers/seed'
import { themes, siteSettings } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

type RenderHook = (html: RenderHtml, ctx: { event: H3Event }) => Promise<void>
interface RenderHtml { htmlAttrs: string[]; head: string[]; bodyAppend: string[] }

globalThis.defineNitroPlugin = ((fn: unknown) => fn) as never

function captureRenderHook(plugin: (nitro: unknown) => void): RenderHook {
  let hook: RenderHook | undefined
  plugin({ hooks: { hook: (name: string, fn: RenderHook) => { if (name === 'render:html') hook = fn } } })
  return hook!
}

const { ON_PRIMARY_BUTTON_CSS, accentReadabilityCss, appearanceCss } = await import('../../shared/lib/theme-customizer')
const { default: settingsPlugin } = await import('../../server/plugins/site-settings-resolver')
const { default: themePlugin } = await import('../../server/plugins/theme-resolver')
const { clearAppearanceCache } = await import('../../server/utils/appearance-cache')
const { clearCachedThemeCss } = await import('../../server/utils/theme-cache')
const themeKv = await import('../../server/utils/cf-theme-kv')
const themeCache = await import('../../server/utils/theme-cache')

const renderSettings = captureRenderHook(settingsPlugin as never)
const renderTheme = captureRenderHook(themePlugin as never)

const SITE = 'site-ssr-inject-01'
const OTHER = 'site-ssr-inject-02'

const kvStore = new Map<string, string>()
const kv = {
  get: vi.fn(async (k: string) => kvStore.get(k) ?? null),
  put: vi.fn(async (k: string, v: string) => { kvStore.set(k, v) }),
  delete: vi.fn(async (k: string) => { kvStore.delete(k) }),
  list: vi.fn(async ({ prefix }: { prefix?: string }) => ({ keys: [...kvStore.keys()].filter(k => !prefix || k.startsWith(prefix)).map(name => ({ name })), list_complete: true })),
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'ssr.localhost' })
  await seedSite(db, { id: OTHER, domain: 'ssr2.localhost' })
})
afterAll(teardownTestDb)

function ev(opts: { siteId?: string | null; path?: string; headers?: Record<string, string>; previewId?: string } = {}) {
  const e = createMockEvent({ siteId: opts.siteId ?? SITE, path: opts.path ?? '/', headers: { host: 'ssr.localhost', ...opts.headers } }) as unknown as H3Event & { context: Record<string, unknown> }
  if (opts.siteId === null) e.context.siteId = null
  e.context.cloudflare = { env: { PLUGIN_KV: kv } }
  if (opts.previewId) e.context.themePreviewId = opts.previewId
  return e as unknown as H3Event
}

const blank = (): RenderHtml => ({ htmlAttrs: [], head: [], bodyAppend: [] })

async function setSetting(key: string, value: string) {
  const db = getCurrentTestDb()
  await db.delete(siteSettings).where(and(eq(siteSettings.siteId, SITE), eq(siteSettings.key, key)))
  await seedSetting(db, SITE, key, value)
  clearAppearanceCache(SITE)
}

// ── site-settings-resolver ─────────────────────────────────────────────────────

describe('site-settings-resolver', () => {
  beforeEach(async () => {
    const db = getCurrentTestDb()
    await db.delete(siteSettings).where(eq(siteSettings.siteId, SITE))
    clearAppearanceCache(SITE)
    const { clearSettingsCache } = await import('../../server/utils/settings')
    clearSettingsCache()
  })

  it('does nothing without a resolved site', async () => {
    const html = blank()
    await renderSettings(html, { event: ev({ siteId: null }) })
    expect(html).toEqual(blank())
  })

  it('forces a light/dark site through the attribute color-mode reads, only on public pages', async () => {
    await setSetting('theme.dark_mode', 'dark')
    const pub = blank()
    await renderSettings(pub, { event: ev() })
    expect(pub.htmlAttrs).toEqual(['data-color-mode-forced="dark"'])
    expect(pub.head.join('')).not.toContain('<script')

    const admin = blank()
    await renderSettings(admin, { event: ev({ path: '/admin/settings' }) })
    expect(admin.htmlAttrs).toEqual([])

    await setSetting('theme.dark_mode', 'auto')
    const auto = blank()
    await renderSettings(auto, { event: ev() })
    expect(auto.htmlAttrs).toEqual([])
  })

  it('injects the public site primary colour and block palette on public pages only, never bleeding into admin', async () => {
    await setSetting('theme.primary_color', '#ff0066')
    const admin = blank()
    await renderSettings(admin, { event: ev({ path: '/admin' }) })
    expect(admin.head.join('')).not.toContain('--nuxflow-primary')
    expect(admin.head.join('')).not.toContain('--ui-color-primary')

    const pub = blank()
    await renderSettings(pub, { event: ev() })
    const head = pub.head.join('')
    expect(head).toContain('--nuxflow-primary:#ff0066')
    expect(head).toContain('--ui-color-primary-500:#ff0066')
    expect(head).toContain('--ui-color-primary-50:color-mix(in oklab,#ff0066 8%,white)')
    // Text on accent-filled buttons: whichever of white or dark reads better on it.
    expect(head).toMatch(/--nuxflow-on-primary:#(?:ffffff|0f172a)/)
    expect(head).toContain(ON_PRIMARY_BUTTON_CSS)
    expect(admin.head.join('')).not.toContain(ON_PRIMARY_BUTTON_CSS)
  })

  it('keeps accent buttons readable on public pages even when no accent is chosen', async () => {
    await setSetting('theme.primary_color', '')
    const pub = blank()
    await renderSettings(pub, { event: ev() })
    expect(pub.head.join('')).toContain(`<style data-nuxflow-on-primary>${accentReadabilityCss('')}</style>`)
    expect(pub.head.join('')).toContain('var(--ui-color-primary-700)')
  })

  it.each([
    'red;}</style><script>alert(1)</script>',
    'url(https://evil.test/x)',
    'expression(alert(1))',
    '#fff;background:url(x)',
  ])('drops an unsafe primary colour value: %s', async (value) => {
    await setSetting('theme.primary_color', value)
    const html = blank()
    await renderSettings(html, { event: ev() })
    expect(html.head.join('')).not.toContain('--nuxflow-primary')
    expect(html.head.join('')).not.toContain('<script>alert')
  })

  it('only loads fonts from the allowlist', async () => {
    await setSetting('theme.font_sans', 'Inter')
    const ok = blank()
    await renderSettings(ok, { event: ev() })
    const head = ok.head.join('\n')
    expect(head).toContain('/_nuxflow/fonts.css?f=Inter')
    expect(head).toContain(`--nuxflow-font:'Inter'`)

    await setSetting('theme.font_sans', `Evil'</style><script>x</script>`)
    const bad = blank()
    await renderSettings(bad, { event: ev() })
    expect(bad.head.join('')).not.toContain('fonts.css')
    expect(bad.head.join('')).not.toContain('fonts.googleapis.com')
    expect(bad.head.join('')).not.toContain('<script>x')
  })

  it('loads the heading font too, in one stylesheet, and applies it to headings', async () => {
    await setSetting('theme.font_sans', 'Lora')
    await setSetting('theme.font_heading', 'Playfair Display')
    const html = blank()
    await renderSettings(html, { event: ev() })
    const head = html.head.join('\n')
    expect(head).toContain('/_nuxflow/fonts.css?f=Lora%2CPlayfair%20Display')
    expect(head).toContain(`--nuxflow-heading-font:'Playfair Display',Georgia,serif`)
    expect(head).toContain('h1,h2,h3,h4,h5,h6{font-family:var(--nuxflow-heading-font)}')
  })

  describe('custom head/body HTML consent gating', () => {
    const TAG = '<script src="https://analytics.test/t.js"></script>'
    beforeEach(async () => {
      await setSetting('appearance.custom_head_html', TAG)
      await setSetting('appearance.custom_body_html', '<noscript>pixel</noscript>')
    })

    it('injects directly for a visitor outside the GDPR zone', async () => {
      const html = blank()
      await renderSettings(html, { event: ev({ headers: { 'cf-ipcountry': 'US' } }) })
      expect(html.head).toContain(TAG)
      expect(html.bodyAppend).toContain('<noscript>pixel</noscript>')
    })

    it('wraps the code inert (with an activation script) for a GDPR visitor without consent', async () => {
      const html = blank()
      await renderSettings(html, { event: ev({ headers: { 'cf-ipcountry': 'DE' } }) })
      expect(html.head).not.toContain(TAG)
      expect(html.head).toContain(`<template data-nuxflow-consent-html="head" data-nuxflow-consent-cat="any">${TAG}</template>`)
      expect(html.bodyAppend.join('')).toContain('nuxflow:consent-updated')
    })

    // The page cache keys on region only (pageCacheVariant), so the HTML must not depend on
    // the consent cookie: a consented GDPR visitor gets the same held-back markup, and the
    // activation script (which checks the cookie on load) runs the code in their browser.
    it('holds the code back for a GDPR visitor even with consent — activated client-side', async () => {
      const cookie = `nuxflow_consent=${encodeURIComponent(JSON.stringify({ necessary: true, analytics: true, marketing: false }))}`
      const consented = blank()
      await renderSettings(consented, { event: ev({ headers: { 'cf-ipcountry': 'FR', cookie } }) })
      const anonymous = blank()
      await renderSettings(anonymous, { event: ev({ headers: { 'cf-ipcountry': 'FR' } }) })

      expect(consented.head).not.toContain(TAG)
      expect(consented.head).toContain(`<template data-nuxflow-consent-html="head" data-nuxflow-consent-cat="any">${TAG}</template>`)
      expect(consented.bodyAppend.join('')).toContain('activate();')
      expect(consented).toEqual(anonymous)
    })

    it('marks the page for the cookie banner when it holds code back', async () => {
      const held = blank()
      await renderSettings(held, { event: ev({ headers: { 'cf-ipcountry': 'GB' } }) })
      expect(held.htmlAttrs).toContain('data-nuxflow-consent-needed')
      const free = blank()
      await renderSettings(free, { event: ev({ headers: { 'cf-ipcountry': 'US' } }) })
      expect(free.htmlAttrs).not.toContain('data-nuxflow-consent-needed')
    })

    it('loads the code straight away for everyone when Settings → Cookies turns the wait off', async () => {
      const db = getCurrentTestDb()
      await db.delete(siteSettings).where(and(eq(siteSettings.siteId, SITE), eq(siteSettings.key, 'privacy.cookie_banner')))
      await seedSetting(db, SITE, 'privacy.cookie_banner', { mode: 'auto', codeWaitsForConsent: false })
      clearAppearanceCache(SITE)
      const html = blank()
      await renderSettings(html, { event: ev({ headers: { 'cf-ipcountry': 'DE' } }) })
      expect(html.head).toContain(TAG)
      expect(html.head.join('')).not.toContain('data-nuxflow-consent-html')
      expect(html.htmlAttrs).not.toContain('data-nuxflow-consent-needed')
    })

    it('never injects custom code into the admin', async () => {
      const html = blank()
      await renderSettings(html, { event: ev({ path: '/admin', headers: { 'cf-ipcountry': 'US' } }) })
      expect(html.head.join('')).not.toContain('analytics.test')
      expect(html.bodyAppend).toEqual([])
    })
  })
})

// ── cf-theme-kv ────────────────────────────────────────────────────────────────

describe('cf-theme-kv', () => {
  it('putThemeCSS sanitizes, bumps cssVersion, and writes a new versioned key each publish', async () => {
    const db = getCurrentTestDb()
    await db.insert(themes).values({ id: 'th-put', siteId: SITE, packageName: 'x', name: 'X', version: '1', hasCss: true })

    await themeKv.putThemeCSS(ev(), SITE, 'th-put', 'body{color:red}</style><script>alert(1)</script>')
    await themeKv.putThemeCSS(ev(), SITE, 'th-put', 'body{color:blue}')

    const row = await db.query.themes.findFirst({ where: eq(themes.id, 'th-put') })
    expect(row?.cssVersion).toBe(2)
    expect(kvStore.get(`theme:${SITE}:th-put:css:v1`)).not.toContain('</style')
    expect(kvStore.get(`theme:${SITE}:th-put:css:v2`)).toBe('body{color:blue}')

    clearCachedThemeCss(SITE, 'th-put')
    expect(await themeKv.getThemeCSS(ev(), SITE, 'th-put')).toBe('body{color:blue}')
  })

  it('sanitizes on read, and ignores the old unversioned key', async () => {
    const db = getCurrentTestDb()
    await db.insert(themes).values({ id: 'th-v0', siteId: SITE, packageName: 'x', name: 'L', version: '1', hasCss: true })
    kvStore.set(`theme:${SITE}:th-v0:css`, 'a{color:red}')
    expect(await themeKv.getThemeCSS(ev(), SITE, 'th-v0')).toBeNull()

    clearCachedThemeCss(SITE, 'th-v0')
    kvStore.set(`theme:${SITE}:th-v0:css:v0`, 'a{background:url(https://evil.test/?x)}')
    expect(await themeKv.getThemeCSS(ev(), SITE, 'th-v0')).not.toContain('evil.test')
  })

  it('503s on publish without a KV binding', async () => {
    vi.resetModules()
    const fresh = await import('../../server/utils/cf-theme-kv')
    const noKv = createMockEvent({ siteId: SITE }) as unknown as H3Event
    await expect(fresh.putThemeCSS(noKv, SITE, 'th-put', 'a{}')).rejects.toMatchObject({ statusCode: 503 })
  })

  it('deletes every published version of the CSS (publishing keeps the old ones) and the demo payload', async () => {
    await themeKv.putThemeDemo(ev(), SITE, 'th-put', '{"demo":1}')
    expect(await themeKv.getThemeDemo(ev(), SITE, 'th-put')).toBe('{"demo":1}')
    kvStore.set(`theme:${SITE}:th-put-2:css:v1`, 'a{}') // another theme, not touched
    expect(kvStore.has(`theme:${SITE}:th-put:css:v1`)).toBe(true)
    await themeKv.deleteThemeDemo(ev(), SITE, 'th-put')
    await themeKv.deleteThemeCSS(ev(), SITE, 'th-put')
    expect(await themeKv.getThemeDemo(ev(), SITE, 'th-put')).toBeNull()
    expect(kvStore.has(`theme:${SITE}:th-put:css:v1`)).toBe(false)
    expect(kvStore.has(`theme:${SITE}:th-put:css:v2`)).toBe(false)
    expect(kvStore.has(`theme:${SITE}:th-put-2:css:v1`)).toBe(true)
  })
})

// ── theme-resolver ─────────────────────────────────────────────────────────────

describe('theme-resolver', () => {
  beforeAll(async () => {
    const db = getCurrentTestDb()
    await db.update(themes).set({ isActive: false }).where(eq(themes.siteId, SITE))
    await db.insert(themes).values([
      { id: 'th-active', siteId: SITE, packageName: 'pkg-active', name: 'Active', version: '1', hasCss: true, isActive: true },
      { id: 'th-preview', siteId: SITE, packageName: 'pkg-preview', name: 'Preview', version: '1', hasCss: true },
      { id: 'th-foreign', siteId: OTHER, packageName: 'pkg-foreign', name: 'Foreign', version: '1', hasCss: true },
    ])
    kvStore.set(`theme:${SITE}:th-active:css:v0`, ':root{--a:1}')
    kvStore.set(`theme:${SITE}:th-preview:css:v0`, ':root{--p:1}')
    kvStore.set(`theme:${OTHER}:th-foreign:css:v0`, ':root{--foreign:1}')
  })

  beforeEach(async () => {
    await themeCache.clearActiveThemeCache(ev(), SITE)
    for (const id of ['th-active', 'th-preview', 'th-foreign', 'th-base', 'th-cust']) clearCachedThemeCss(SITE, id)
  })

  it('injects the active theme\'s CSS on public pages but never in the admin', async () => {
    const pub = blank()
    await renderTheme(pub, { event: ev() })
    expect(pub.head).toEqual(['<style data-nuxflow-theme>:root{--a:1}</style>'])

    const admin = blank()
    await renderTheme(admin, { event: ev({ path: '/admin/themes' }) })
    expect(admin.head).toEqual([])
  })

  it('goes before the site\'s own accent colour and fonts, so they win over the theme\'s (QA BUG-013)', async () => {
    const html = blank()
    html.head.push('<link rel="preconnect">', '<style data-nuxflow-on-primary>a</style>', '<style data-nuxflow-appearance>b</style>', '<style>custom</style>')
    await renderTheme(html, { event: ev() })
    expect(html.head).toEqual([
      '<link rel="preconnect">',
      '<style data-nuxflow-theme>:root{--a:1}</style>',
      '<style data-nuxflow-on-primary>a</style>',
      '<style data-nuxflow-appearance>b</style>',
      '<style>custom</style>',
    ])
  })

  it('serves a preview theme instead of the active one when the preview middleware set one', async () => {
    const html = blank()
    await renderTheme(html, { event: ev({ previewId: 'th-preview' }) })
    expect(html.head).toEqual(['<style data-nuxflow-theme="preview">:root{--p:1}</style>'])
  })

  it('ignores a preview id belonging to another site and falls back to the active theme', async () => {
    const html = blank()
    await renderTheme(html, { event: ev({ previewId: 'th-foreign' }) })
    expect(html.head.join('')).not.toContain('--foreign')
    expect(html.head).toEqual(['<style data-nuxflow-theme>:root{--a:1}</style>'])
  })

  it('injects a customizer theme after its base theme so the customizer wins the cascade', async () => {
    const db = getCurrentTestDb()
    await db.update(themes).set({ isActive: false }).where(eq(themes.id, 'th-active'))
    await db.insert(themes).values([
      { id: 'th-base', siteId: SITE, packageName: 'pkg-base', name: 'Base', version: '1', hasCss: true },
      { id: 'th-cust', siteId: SITE, packageName: '@customizer/site', name: 'Custom', version: '1', hasCss: true, isActive: true },
    ])
    kvStore.set(`theme:${SITE}:th-base:css:v0`, ':root{--x:base}')
    kvStore.set(`theme:${SITE}:th-cust:css:v0`, ':root{--x:custom}')
    await seedSetting(db, SITE, 'theme.base_theme_id', 'th-base')

    const html = blank()
    await renderTheme(html, { event: ev() })
    expect(html.head).toEqual([
      '<style data-nuxflow-theme="base">:root{--x:base}</style>',
      '<style data-nuxflow-theme="customizer">:root{--x:custom}</style>',
    ])
  })

  it('swallows lookup failures instead of breaking the page render', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    kv.get.mockRejectedValueOnce(new Error('KV down'))
    const html = blank()
    await expect(renderTheme(html, { event: ev() })).resolves.toBeUndefined()
    spy.mockRestore()
  })

  // Another isolate has the old active theme cached and never sees the switch's own
  // clearActiveThemeCache(). The cache clear that follows every switch (a new cache
  // version) must be enough: pages it renders under that version show the new theme.
  it('drops a remembered active theme as soon as the cache version changes', async () => {
    const db = getCurrentTestDb()
    kv.get.mockReset()
    kv.get.mockImplementation(async (k: string) => kvStore.get(k) ?? null)
    const render = async () => {
      const html = blank()
      await renderTheme(html, { event: ev() })
      return html.head.join('')
    }
    const switchTo = async (id: string) => {
      await db.update(themes).set({ isActive: false }).where(eq(themes.siteId, SITE))
      await db.update(themes).set({ isActive: true }).where(eq(themes.id, id))
    }
    // A new version in KV, seen once this isolate's short memory of the version (30 s)
    // runs out — while its memory of the active theme (60 s) would still be good.
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const newVersion = (v: string) => {
      kvStore.set(`cache-version:${SITE}`, v)
      now += 31_000
    }

    expect(await render()).toContain('--x:custom')
    await switchTo('th-active')
    expect(await render()).toContain('--x:custom') // still remembered, as before

    newVersion('mabc1234-aaaaaa')
    expect(await render()).toBe('<style data-nuxflow-theme>:root{--a:1}</style>')

    // Leave the Customizer theme active for the tests below.
    await switchTo('th-cust')
    newVersion('mabc1235-bbbbbb')
    expect(await render()).toContain('--x:custom')
    clock.mockRestore()
  })
})

// ── The Canvas editor's frame: /_nuxflow/editor-styles ─────────────────────────
// Runs after theme-resolver's tests, so the site's active theme is the Customizer one
// on top of th-base.

describe('editor styles (the Canvas editor frame)', () => {
  it('keeps only https stylesheet links and <style> blocks from custom head HTML', async () => {
    const { stylesFromHeadHtml } = await import('../../server/utils/site-styles')
    const result = stylesFromHeadHtml([
      '<link rel="preconnect" href="https://fonts.googleapis.com">',
      '<link rel="stylesheet" href="https://fonts.example/a.css">',
      `<link href='http://insecure.example/b.css' rel='stylesheet'>`,
      '<link rel="stylesheet" href="javascript:alert(1)">',
      '<script>alert(1)</script><script src="https://evil.example/x.js"></script>',
      '<meta name="x" content="y">',
      '<style>.a{color:red}</style >',
      '<STYLE media="screen">.b{color:blue}</STYLE>',
    ].join(''))
    expect(result).toEqual({
      links: ['https://fonts.example/a.css'],
      styles: ['.a{color:red}', '.b{color:blue}'],
    })
  })

  it('returns the site\'s look in public-page order, with no markup', async () => {
    await setSetting('theme.dark_mode', 'dark')
    await setSetting('theme.primary_color', '#c8a57a')
    await setSetting('theme.font_sans', 'Inter')
    await setSetting('appearance.custom_head_html', '<link rel="stylesheet" href="https://fonts.example/serif.css"><style>h1{font-family:Serif}</style><script>steal()</script>')

    const { loadEditorSiteStyles } = await import('../../server/utils/site-styles')
    const styles = await loadEditorSiteStyles(ev(), SITE)
    expect(styles.darkMode).toBe('dark')
    expect(styles.links).toEqual([
      'https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&display=swap',
      'https://fonts.example/serif.css',
    ])
    // Theme first, so the site's accent colour and fonts win over a theme's own (QA BUG-013).
    expect(styles.styles).toEqual([
      ':root{--x:base}',
      ':root{--x:custom}',
      accentReadabilityCss('#c8a57a'),
      appearanceCss({ primaryColor: '#c8a57a', bodyFont: 'Inter', headingFont: 'same' }),
      'h1{font-family:Serif}',
    ])
    expect(JSON.stringify(styles)).not.toContain('steal')
  })

  it('is for the site\'s content team only', async () => {
    const { default: route } = await import('../../server/routes/_nuxflow/editor-styles.get')
    const { seedUser, seedRole } = await import('../helpers/seed')
    const db = getCurrentTestDb()
    const author = { id: 'u-styles-author' }
    const member = { id: 'u-styles-member' }
    await seedUser(db, { id: author.id, email: 'author@styles.test' })
    await seedUser(db, { id: member.id, email: 'member@styles.test' })
    await seedRole(db, author.id, SITE, 'author')
    await seedRole(db, member.id, SITE, 'member')

    const call = (userId?: string) => {
      const e = createMockEvent({ siteId: SITE, session: userId ? { user: { id: userId, name: 'U', email: 'u@styles.test' } } : undefined }) as unknown as H3Event & { context: Record<string, unknown> }
      e.context.cloudflare = { env: { PLUGIN_KV: kv } }
      return (route as unknown as (ev: H3Event) => Promise<{ darkMode: string }>)(e)
    }

    await expect(call()).rejects.toMatchObject({ statusCode: 401 })
    await expect(call(member.id)).rejects.toMatchObject({ statusCode: 403 })
    await expect(call(author.id)).resolves.toMatchObject({ darkMode: 'dark' })
  })
})
