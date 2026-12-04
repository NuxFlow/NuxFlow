/**
 * Small content-editor fixes (MYSTUFF content-editor audit B13–B15).
 *
 * - The title box and details card use the content type's own name.
 * - Picking a "Publish on" time that has already passed says so.
 * - Headings in a post's body start at 2 (the title is the page's heading 1): "# " gives one.
 */
import { test, expect } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

let contentId: string | null = null

test.afterEach(async ({ request }) => {
  if (contentId) await request.delete(`/api/v1/content/${contentId}`)
  contentId = null
})

test('a post says "Post", warns about a past schedule time, and "# " makes a heading 2', async ({ page }) => {
  const res = await page.request.post('/api/v1/content', {
    data: { title: 'Small fixes', slug: `small-fixes-${Date.now()}`, typeSlug: 'post', status: 'draft' },
  })
  expect(res.ok()).toBeTruthy()
  contentId = (await res.json()).id as string
  await gotoHydrated(page, `/admin/content/${contentId}`)

  await expect(page.getByPlaceholder('Post title')).toHaveValue('Small fixes', { timeout: 15_000 })
  await expect(page.getByText('Post details')).toBeVisible()

  await page.getByRole('combobox', { name: 'Status' }).click()
  await page.getByRole('option', { name: 'Scheduled' }).click()
  await page.getByLabel('Publish on').fill('2020-01-01T09:00')
  await expect(page.getByTestId('schedule-passed')).toBeVisible()
  await page.getByLabel('Publish on').fill('2099-01-01T09:00')
  await expect(page.getByTestId('schedule-passed')).toHaveCount(0)

  const editor = page.locator('.ProseMirror').first()
  await editor.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('# Big part')
  await expect(editor.locator('h2', { hasText: 'Big part' })).toBeVisible()
  await expect(editor.locator('h1')).toHaveCount(0)
})

test('the Slug box shows the full address, and says a live page keeps its old one working', async ({ page }) => {
  const slug = `address-${Date.now()}`
  const res = await page.request.post('/api/v1/content', {
    data: { title: 'Address test', slug, status: 'published', content: { type: 'doc', content: [] } },
  })
  expect(res.ok()).toBeTruthy()
  contentId = (await res.json()).id as string
  await gotoHydrated(page, `/admin/content/${contentId}`)

  await expect(page.getByTestId('full-address')).toHaveText(new RegExp(`^https?://[^/]+/${slug}$`), { timeout: 15_000 })
  await expect(page.getByTestId('address-redirect-note')).toHaveCount(0)
  await page.getByRole('textbox', { name: 'Slug' }).fill(`${slug}-new`)
  await expect(page.getByTestId('full-address')).toHaveText(new RegExp(`/${slug}-new$`))
  await expect(page.getByTestId('address-redirect-note')).toBeVisible()
})

test('publishing a page with gaps lists them first, and Publish anyway carries on', async ({ page }) => {
  const res = await page.request.post('/api/v1/content', {
    data: { title: 'Check before publishing', slug: `prepublish-${Date.now()}`, typeSlug: 'post', status: 'draft', content: { type: 'doc', content: [] } },
  })
  expect(res.ok()).toBeTruthy()
  contentId = (await res.json()).id as string
  await gotoHydrated(page, `/admin/content/${contentId}`)
  await expect(page.getByPlaceholder('Post title')).toHaveValue('Check before publishing', { timeout: 15_000 })

  await page.getByTestId('publish-button').click()
  const items = page.getByTestId('confirm-items')
  await expect(items).toContainText('no content yet')
  await expect(items).toContainText('no featured image')
  await page.getByRole('button', { name: 'Go back and fix' }).click()
  expect((await (await page.request.get(`/api/v1/content/${contentId}`)).json()).status).toBe('draft')

  await page.getByTestId('publish-button').click()
  await page.getByRole('button', { name: 'Publish anyway' }).click()
  await expect.poll(async () => (await (await page.request.get(`/api/v1/content/${contentId}`)).json()).status, { timeout: 15_000 }).toBe('published')
})
