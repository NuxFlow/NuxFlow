import { test, expect, request as playwrightRequest, type APIRequestContext } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

/**
 * The site's own menus as a visitor meets them: a drop-down's parent lit on its pages,
 * Escape closing what's open, labelled menus, and the sidebar still there on a phone.
 */

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:8787'
const run = Date.now().toString(36)
const parentSlug = `menu-parent-${run}`
const childSlug = `menu-child-${run}`
let admin: APIRequestContext
const created: { content: string[]; menus: string[] } = { content: [], menus: [] }
// Menus that held these places before, given them back afterwards.
const previous: { id: string; location: string }[] = []

test.beforeAll(async () => {
  admin = await playwrightRequest.newContext({ baseURL: BASE_URL, storageState: ADMIN_STORAGE_STATE_PATH })
  for (const [slug, title] of [[parentSlug, 'Menu parent'], [childSlug, 'Menu child']]) {
    const res = await admin.post('/api/v1/content', {
      data: { title, slug, status: 'published', content: { type: 'canvas', blocks: [{ id: 'a', type: 'canvas-text', props: { content: `<p>${title}</p>` } }] } },
    })
    expect(res.ok(), await res.text()).toBe(true)
    created.content.push((await res.json() as { id: string }).id)
  }
  const list = await (await admin.get('/api/v1/menus')).json() as { menus: { id: string; location: string | null; locale: string | null }[] }
  for (const m of list.menus) if (!m.locale && (m.location === 'header' || m.location === 'sidebar' || m.location === 'footer')) previous.push({ id: m.id, location: m.location })

  const [parentId, childId] = created.content
  const link = (id: string, label: string, contentId: string, slug: string) => ({ id, label, type: 'page', contentId, slug, target: '_self' })
  for (const [location, items] of [
    ['header', [
      { ...link('p', 'Parent', parentId!, parentSlug), children: [link('c', 'Child', childId!, childSlug)] },
      { id: 'h', label: 'Services', type: 'heading', target: '_self', children: [{ id: 'hc', label: 'Our blog', type: 'url', url: '/blog', target: '_self' }] },
      { id: 'b', label: 'Book now', type: 'url', url: `/${parentSlug}`, target: '_self', style: 'button', children: [] },
    ]],
    ['sidebar', [{ ...link('s', 'Side child', childId!, childSlug), children: [] }]],
    ['footer', [
      { id: 'fc', label: 'Company', type: 'heading', target: '_self', children: [link('f1', 'About the parent', parentId!, parentSlug)] },
      { id: 'fl', label: 'Privacy notice', type: 'url', url: '/privacy', target: '_self', children: [] },
      { id: 'fin', label: 'Members area', type: 'url', url: '/account', target: '_self', show: 'signed-in', children: [] },
      { id: 'fout', label: 'Join us', type: 'url', url: '/register', target: '_self', show: 'signed-out', children: [] },
      { id: 'fx', label: 'Our partner', type: 'url', url: 'https://partner.example', target: '_blank', icon: 'gift', rel: 'sponsored', children: [] },
    ]],
  ] as const) {
    const res = await admin.post('/api/v1/menus', { data: { name: `${location} ${run}`, location } })
    expect(res.ok(), await res.text()).toBe(true)
    const id = (await res.json() as { id: string }).id
    created.menus.push(id)
    expect((await admin.patch(`/api/v1/menus/${id}`, { data: { items } })).ok()).toBe(true)
  }
})

test.afterAll(async () => {
  for (const id of created.menus) await admin.delete(`/api/v1/menus/${id}`)
  for (const m of previous) await admin.patch(`/api/v1/menus/${m.id}`, { data: { location: m.location } })
  for (const id of created.content) await admin.delete(`/api/v1/content/${id}`)
  await admin.dispose()
})

test('desktop: the drop-down parent is lit on its page, and Escape closes the drop-down', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await gotoHydrated(page, `/${childSlug}`)
  const mainMenu = page.getByRole('navigation', { name: 'Main menu' })
  await expect(mainMenu.getByRole('link', { name: 'Parent' })).toHaveAttribute('data-active-trail', 'true')

  const toggle = mainMenu.getByRole('button', { name: 'Parent submenu' })
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(mainMenu.getByRole('link', { name: 'Child' })).toHaveAttribute('aria-current', 'page')
  await page.keyboard.press('Escape')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(toggle).toBeFocused()

  await expect(page.getByRole('navigation', { name: 'Side menu' }).getByRole('link', { name: 'Side child' })).toBeVisible()
})

test('desktop: a heading opens its drop-down without going anywhere, and a button item looks like one', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await gotoHydrated(page, `/${parentSlug}`)
  const mainMenu = page.getByRole('navigation', { name: 'Main menu' })
  await expect(mainMenu.getByRole('link', { name: 'Services' })).toHaveCount(0)
  const heading = mainMenu.getByRole('button', { name: 'Services' })
  await heading.click()
  await expect(heading).toHaveAttribute('aria-expanded', 'true')
  await expect(page).toHaveURL(new RegExp(`/${parentSlug}$`))
  await expect(mainMenu.getByRole('link', { name: 'Our blog' })).toBeVisible()
  await expect(mainMenu.getByRole('link', { name: 'Book now' })).toHaveClass(/nuxflow-menu-button/)
})

test('phone: the menu button says whether it is open, Escape closes it, and the sidebar is below the page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await gotoHydrated(page, `/${parentSlug}`)
  const button = page.getByRole('button', { name: 'Open menu' })
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  await button.click()
  const close = page.getByRole('button', { name: 'Close menu' })
  await expect(close).toHaveAttribute('aria-expanded', 'true')
  const mobileMenu = page.locator('#site-mobile-menu')
  await expect(mobileMenu.getByRole('link', { name: 'Child' })).toBeVisible()
  await expect(mobileMenu.getByText('Services', { exact: true })).toBeVisible()
  await expect(mobileMenu.getByRole('link', { name: 'Services' })).toHaveCount(0)
  await expect(mobileMenu.getByRole('link', { name: 'Book now' })).toHaveClass(/nuxflow-menu-button/)
  await page.keyboard.press('Escape')
  await expect(page.locator('#site-mobile-menu')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Open menu' })).toBeFocused()

  await expect(page.getByRole('navigation', { name: 'Side menu' }).getByRole('link', { name: 'Side child' })).toBeVisible()
})

test('footer: an item with links under it is a column; single links sit in the bottom row', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await gotoHydrated(page, `/${parentSlug}`)
  const column = page.locator('.nuxflow-footer-column', { hasText: 'Company' })
  await expect(column.getByRole('link', { name: 'About the parent' })).toBeVisible()
  await expect(column.getByRole('link', { name: 'Company' })).toHaveCount(0)
  await expect(page.locator('footer').getByRole('link', { name: 'Privacy notice' })).toBeVisible()
  // One footer landmark: the columns.
  await expect(page.getByRole('navigation', { name: 'Footer menu' })).toHaveCount(1)
})

test('a link can carry an icon and a sponsored rel', async ({ page }) => {
  await gotoHydrated(page, `/${parentSlug}`)
  const partner = page.getByRole('contentinfo').getByRole('link', { name: 'Our partner' })
  await expect(partner).toHaveAttribute('rel', 'sponsored noopener noreferrer')
  await expect(partner).toHaveAttribute('target', '_blank')
  await expect(partner.locator('.nuxflow-menu-icon')).toBeVisible()
})

test('an item for signed-out visitors shows to them, and one for signed-in visitors to the team', async ({ page, browser }) => {
  await gotoHydrated(page, `/${parentSlug}`)
  const footer = page.getByRole('contentinfo')
  await expect(footer.getByRole('link', { name: 'Join us' })).toBeVisible()
  await expect(footer.getByRole('link', { name: 'Members area' })).toHaveCount(0)

  const signedIn = await browser.newContext({ storageState: ADMIN_STORAGE_STATE_PATH })
  const adminPage = await signedIn.newPage()
  await gotoHydrated(adminPage, `/${parentSlug}`)
  const adminFooter = adminPage.getByRole('contentinfo')
  await expect(adminFooter.getByRole('link', { name: 'Members area' })).toBeVisible()
  await expect(adminFooter.getByRole('link', { name: 'Join us' })).toHaveCount(0)
  await signedIn.close()
})

test('a header menu too long for a small laptop folds into the menu button', async ({ page }) => {
  const headerId = created.menus[0]!
  const original = (await (await admin.get(`/api/v1/menus/${headerId}`)).json() as { items: unknown[] }).items
  const many = Array.from({ length: 14 }, (_, i) => ({ id: `long${i}`, label: `Long menu item ${i + 1}`, type: 'url', url: `/long-${i}`, target: '_self', children: [] }))
  expect((await admin.patch(`/api/v1/menus/${headerId}`, { data: { items: many } })).ok()).toBe(true)
  try {
    await page.setViewportSize({ width: 1100, height: 800 })
    await gotoHydrated(page, `/${parentSlug}`)
    const button = page.getByRole('button', { name: 'Open menu' })
    await expect(button).toBeVisible()
    await expect(page.locator('header[data-menu-compact]')).toHaveCount(1)
    await button.click()
    await expect(page.locator('#site-mobile-menu').getByRole('link', { name: 'Long menu item 14' })).toBeVisible()
  } finally {
    expect((await admin.patch(`/api/v1/menus/${headerId}`, { data: { items: original } })).ok()).toBe(true)
  }

  // A short menu stays in the header at the same width.
  await gotoHydrated(page, `/${parentSlug}`)
  await expect(page.getByRole('navigation', { name: 'Main menu' }).getByRole('link', { name: 'Parent' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open menu' })).toBeHidden()
})

test('a Links block shows a menu inside a page, without the items for some visitors only', async ({ page }) => {
  const footerId = created.menus[2]!
  const slug = `menu-links-${run}`
  const res = await admin.post('/api/v1/content', {
    data: { title: 'Links block page', slug, status: 'published', content: { type: 'canvas', blocks: [
      { id: 'links', type: 'canvas-links', props: { menuId: footerId, title: 'Quick links', layout: 'list' } },
    ] } },
  })
  expect(res.ok(), await res.text()).toBe(true)
  created.content.push((await res.json() as { id: string }).id)

  // Server-rendered (no JavaScript needed), so it's in the cached page for search engines.
  const html = await (await page.request.get(`/${slug}`)).text()
  expect(html).toContain('Quick links')
  expect(html).toContain('About the parent')

  await gotoHydrated(page, `/${slug}`)
  const block = page.locator('main .canvas-links')
  await expect(block.getByRole('heading', { name: 'Quick links' })).toBeVisible()
  await expect(block.getByText('Company')).toBeVisible()
  await expect(block.getByRole('link', { name: 'About the parent' })).toHaveAttribute('href', `/${parentSlug}`)
  await expect(block.getByRole('link', { name: 'Our partner' })).toHaveAttribute('rel', 'sponsored noopener noreferrer')
  await expect(block.getByRole('link', { name: 'Members area' })).toHaveCount(0)
})
