/**
 * The Trash (content-editor audit F1): deleting from the Content list moves an item to the
 * Trash, where it can be restored as a draft or deleted for good.
 */
import { test, expect } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

let contentId: string | null = null

test.afterEach(async ({ request }) => {
  if (contentId) await request.delete(`/api/v1/content/${contentId}`, { params: { permanent: '1' } })
  contentId = null
})

test('deleting moves a page to the Trash, where it can be restored or deleted for good', async ({ page }) => {
  const title = `Trash me ${Date.now()}`
  const slug = `trash-${Date.now()}`
  const res = await page.request.post('/api/v1/content', {
    data: { title, slug, typeSlug: 'page', status: 'published', content: { type: 'doc', content: [] } },
  })
  expect(res.ok()).toBeTruthy()
  contentId = (await res.json()).id as string
  const status = async () => (await (await page.request.get(`/api/v1/content/${contentId}`)).json()).status

  await gotoHydrated(page, '/admin/content?type=page')
  await page.getByRole('button', { name: `Move ${title} to the Trash` }).click()
  // It's live, so it asks what its address should do: send it to the homepage.
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByTestId('trash-address-choice')).toBeVisible()
  await dialog.getByLabel('Send visitors to another page').check()
  await dialog.getByTestId('trash-redirect-input').fill('/')
  await dialog.getByRole('button', { name: 'Move to Trash' }).click()
  await expect.poll(status, { timeout: 15_000 }).toBe('trashed')
  const old = await page.request.get(`/${slug}`, { maxRedirects: 0 })
  expect(old.status()).toBe(301)
  expect(old.headers().location).toMatch(/\/$/)
  await expect(page.getByRole('button', { name: `Move ${title} to the Trash` })).toHaveCount(0)

  // The editor shows it's in the Trash and can't be changed.
  await gotoHydrated(page, `/admin/content/${contentId}`)
  await expect(page.getByTestId('trashed-notice')).toBeVisible({ timeout: 15_000 })

  // The Trash view lists it; Restore brings it back as a draft.
  await gotoHydrated(page, '/admin/content?type=page')
  await page.getByRole('combobox', { name: 'Status' }).click()
  await page.getByRole('option', { name: 'Trash' }).click()
  await expect(page.getByTestId('trash-note')).toBeVisible()
  await page.getByRole('button', { name: `Restore ${title}` }).click()
  await expect.poll(status, { timeout: 15_000 }).toBe('draft')
  // Restoring took the redirect away again: the address is the page's own.
  expect((await page.request.get(`/${slug}`, { maxRedirects: 0 })).status()).not.toBe(301)

  // Back in the Trash, then deleted for good after a confirm.
  expect((await page.request.delete(`/api/v1/content/${contentId}`)).ok()).toBeTruthy()
  await page.reload()
  await page.getByRole('combobox', { name: 'Status' }).click()
  await page.getByRole('option', { name: 'Trash' }).click()
  await page.getByRole('button', { name: `Delete ${title} for good` }).click()
  await page.getByRole('button', { name: 'Delete for good' }).click()
  await expect.poll(async () => (await page.request.get(`/api/v1/content/${contentId}`)).status(), { timeout: 15_000 }).toBe(404)
  contentId = null
})
