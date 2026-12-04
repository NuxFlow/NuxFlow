/**
 * How the content editor saves (MYSTUFF content-editor audit B2, B9, B10).
 *
 * - Changing the Status drop-down waits for Save: autosave used to apply it 10 s later,
 *   publishing (or archiving) a page nobody had confirmed.
 * - The save label tells the truth: "All changes saved" on opening, "Unsaved changes"
 *   while something is waiting.
 * - A new page's address stops following its title once you've typed your own.
 */
import { test, expect, type Page } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

let contentId: string | null = null

test.afterEach(async ({ request }) => {
  if (contentId) await request.delete(`/api/v1/content/${contentId}`)
  contentId = null
})

async function createDraft(page: Page): Promise<string> {
  const res = await page.request.post('/api/v1/content', {
    data: {
      title: 'Save behaviour test',
      slug: `save-behaviour-${Date.now()}`,
      status: 'draft',
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }] },
    },
  })
  expect(res.ok()).toBeTruthy()
  return (await res.json()).id as string
}

async function storedStatus(page: Page, id: string): Promise<string> {
  const res = await page.request.get(`/api/v1/content/${id}`)
  return (await res.json()).status as string
}

test('a status picked in the drop-down is only applied by Save, not by autosave', async ({ page }) => {
  test.setTimeout(60_000)
  contentId = await createDraft(page)
  await gotoHydrated(page, `/admin/content/${contentId}`)
  await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 15_000 })

  await page.getByRole('combobox', { name: 'Status' }).click()
  await page.getByRole('option', { name: 'Published' }).click()
  await expect(page.getByTestId('status-change-pending')).toHaveText('Still Draft until you press Save.')
  await expect(page.getByText('Unsaved changes')).toBeVisible()

  // An edit as well, so autosave really runs (it fires 10 s after the last change).
  await page.getByTestId('content-title').locator('input').fill('Save behaviour test, edited')
  await page.waitForTimeout(13_000)
  expect((await (await page.request.get(`/api/v1/content/${contentId}`)).json()).title).toBe('Save behaviour test, edited')
  expect(await storedStatus(page, contentId)).toBe('draft')
  // The status choice is still waiting, so the page still says so.
  await expect(page.getByText('Unsaved changes')).toBeVisible()

  await page.getByRole('button', { name: 'Save', exact: true }).first().click()
  await expect(page.getByText(/^Saved /).first()).toBeVisible({ timeout: 15_000 })
  expect(await storedStatus(page, contentId)).toBe('published')
  await expect(page.getByTestId('status-change-pending')).toHaveCount(0)
})

test('a new page keeps an address typed by hand when the title changes', async ({ page }) => {
  await gotoHydrated(page, '/admin/content/new?type=page')
  await expect(page.getByText('Not saved yet')).toBeVisible()

  const title = page.getByTestId('content-title').locator('input')
  const slug = page.getByLabel('Slug')
  await title.fill('First title')
  await expect(slug).toHaveValue('first-title')

  await slug.fill('my-own-address')
  await title.fill('A different title')
  await expect(slug).toHaveValue('my-own-address')

  // Emptying the address hands it back to the title.
  await slug.fill('')
  await title.fill('Third title')
  await expect(slug).toHaveValue('third-title')
})
