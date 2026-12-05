/**
 * SEO → Bulk edit (SEO audit C10): a published page's search title, description and robots
 * value edited in the table and saved through the normal content PATCH.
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

test('edits a page search title, description and robots from the Bulk edit table', async ({ page }) => {
  const stamp = Date.now()
  const title = `Bulk SEO ${stamp}`
  const res = await page.request.post('/api/v1/content', {
    data: { title, slug: `bulk-seo-${stamp}`, typeSlug: 'page', status: 'published', content: { type: 'doc', content: [] } },
  })
  expect(res.ok()).toBeTruthy()
  contentId = (await res.json()).id as string

  await gotoHydrated(page, '/admin/seo?tab=bulk')
  await page.getByRole('textbox', { name: 'Find a page' }).fill(title)
  const row = page.getByTestId(`bulk-row-${contentId}`)
  await expect(row).toBeVisible({ timeout: 15_000 })
  // Wait for the search to have narrowed the list to this page.
  await expect(page.locator('[data-testid^="bulk-row-"]')).toHaveCount(1, { timeout: 15_000 })

  await row.getByRole('textbox', { name: 'Search title' }).fill('A better search title')
  await row.getByRole('textbox', { name: 'Description' }).fill('A description written for search results.')
  await row.getByRole('combobox', { name: 'Search engines' }).click()
  await page.getByRole('option', { name: 'No index', exact: true }).click()
  await expect(page.getByText('1 unsaved change')).toBeVisible()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(row.getByText('Saved')).toBeVisible({ timeout: 15_000 })

  const saved = await (await page.request.get(`/api/v1/content/${contentId}`)).json()
  expect(saved).toMatchObject({
    seoTitle: 'A better search title',
    seoDescription: 'A description written for search results.',
    metaRobots: 'noindex,follow',
  })
})
