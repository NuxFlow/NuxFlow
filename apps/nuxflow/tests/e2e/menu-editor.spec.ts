import { test, expect, request as playwrightRequest } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

/**
 * Admin → Navigation → a menu: add a link (an address, then a page found by searching),
 * then edit an existing one and save.
 */

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:8787'
const run = Date.now().toString(36)
let menuId = ''

test.beforeAll(async () => {
  const admin = await playwrightRequest.newContext({ baseURL: BASE_URL, storageState: ADMIN_STORAGE_STATE_PATH })
  const created = await admin.post('/api/v1/menus', { data: { name: `Menu ${run}` } })
  expect(created.ok(), await created.text()).toBe(true)
  menuId = (await created.json() as { id: string }).id
  await admin.dispose()
})

test('adds and edits menu items, and saves them', async ({ page }) => {
  await gotoHydrated(page, `/admin/menus/${menuId}`)

  // An address, with a label.
  await page.getByRole('tab', { name: 'Address' }).click()
  await page.getByPlaceholder(/\/about, #contact/).fill('/about')
  await page.getByPlaceholder('Optional').first().fill('About')
  await page.getByRole('button', { name: 'Add to menu' }).click()
  await expect(page.getByText('About', { exact: true }).first()).toBeVisible()

  // A common link.
  await page.getByRole('button', { name: 'Blog', exact: true }).click()
  await page.getByRole('button', { name: 'Add to menu' }).click()

  // Edit the first one's label.
  await page.getByRole('button', { name: 'Edit About' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByPlaceholder('Optional').fill('About us')
  await dialog.getByRole('button', { name: 'Save item' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText('About us').first()).toBeVisible()

  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Menu saved').first()).toBeVisible()

  const res = await page.request.get(`/api/v1/menus/${menuId}`)
  const menu = await res.json() as { items: Array<{ label: string; url?: string }> }
  expect(menu.items.map(i => [i.label, i.url])).toEqual([['About us', '/about'], ['Blog', '/blog']])
})

test('flags a link to a page the site hides, and shows its current address', async ({ page }) => {
  const slug = `menu-draft-${run}`
  const created = await page.request.post('/api/v1/content', {
    data: { title: 'Menu draft page', slug, status: 'draft', content: { type: 'canvas', blocks: [] } },
  })
  expect(created.ok(), await created.text()).toBe(true)
  const contentId = (await created.json() as { id: string }).id
  // Stored with an old slug: the editor shows where the page is now.
  const patched = await page.request.patch(`/api/v1/menus/${menuId}`, {
    data: { items: [{ id: 'd1', label: 'Draft page', type: 'page', contentId, slug: 'old-address', target: '_self', children: [] }] },
  })
  expect(patched.ok(), await patched.text()).toBe(true)

  await gotoHydrated(page, `/admin/menus/${menuId}`)
  await expect(page.getByTestId('menu-link-hidden')).toHaveText('Hidden until published (draft)')
  await expect(page.getByText(`/${slug}`)).toBeVisible()

  await page.request.delete(`/api/v1/content/${contentId}`)
})

test('adds a heading (flagged until it has links) and a button link', async ({ page }) => {
  await page.request.patch(`/api/v1/menus/${menuId}`, { data: { items: [] } })
  await gotoHydrated(page, `/admin/menus/${menuId}`)

  await page.getByRole('tab', { name: 'Heading only' }).click()
  await expect(page.getByRole('button', { name: 'Add to menu' })).toBeDisabled()
  await page.getByPlaceholder('e.g. Services').fill('Services')
  await page.getByRole('button', { name: 'Add to menu' }).click()
  await expect(page.getByText('Not shown until it has links under it')).toBeVisible()

  await page.getByRole('tab', { name: 'Address' }).click()
  await page.getByPlaceholder(/\/about, #contact/).fill('/book')
  await page.getByPlaceholder('Optional').first().fill('Book now')
  await page.getByRole('checkbox', { name: 'Show as a button' }).check()
  await page.getByRole('button', { name: 'Add to menu' }).click()

  // Straight under the heading from the Add item form ("Where" used to be greyed out there).
  await page.getByPlaceholder(/\/about, #contact/).fill('/docs')
  await page.getByPlaceholder('Optional').first().fill('Docs')
  await page.getByRole('combobox', { name: 'Where' }).click()
  await page.getByRole('option', { name: 'Under “Services”' }).click()
  await page.getByRole('button', { name: 'Add to menu' }).click()
  await expect(page.getByText('Not shown until it has links under it')).toHaveCount(0)

  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Menu saved').first()).toBeVisible()
  const menu = await (await page.request.get(`/api/v1/menus/${menuId}`)).json() as { items: Array<{ label: string; type: string; style?: string; children: { label: string }[] }> }
  expect(menu.items.map(i => [i.label, i.type, i.style, i.children.map(c => c.label)])).toEqual([['Services', 'heading', undefined, ['Docs']], ['Book now', 'url', 'button', []]])
})

test('duplicates a menu for another language', async ({ page }) => {
  const name = `Dup source ${run}`
  const created = await page.request.post('/api/v1/menus', { data: { name } })
  expect(created.ok(), await created.text()).toBe(true)
  const sourceId = (await created.json() as { id: string }).id
  const saved = await page.request.patch(`/api/v1/menus/${sourceId}`, {
    data: { name, items: [{ id: 'a', label: 'Contact', type: 'url', url: '/contact', target: '_self', children: [] }] },
  })
  expect(saved.ok(), await saved.text()).toBe(true)

  await gotoHydrated(page, '/admin/menus')
  await page.getByRole('button', { name: `Duplicate ${name}` }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('textbox')).toHaveValue(`${name} (copy)`)
  await dialog.getByRole('button', { name: 'Duplicate' }).click()

  await expect(page).toHaveURL(/\/admin\/menus\/[0-9A-Z]{26}$/)
  const copyId = page.url().split('/').pop()!
  expect(copyId).not.toBe(sourceId)
  const res = await page.request.get(`/api/v1/menus/${copyId}`)
  const copy = await res.json() as { name: string; items: Array<{ id: string; label: string }> }
  expect(copy.name).toBe(`${name} (copy)`)
  expect(copy.items.map(i => i.label)).toEqual(['Contact'])
  expect(copy.items[0]!.id).not.toBe('a')
})
