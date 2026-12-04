/**
 * Team notes in the editor (content-editor audit F13): saved on their own, shown to the
 * team only.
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

test('a team note is saved without changing the page, and comes back after a reload', async ({ page }) => {
  const res = await page.request.post('/api/v1/content', {
    data: { title: 'Note test', slug: `note-${Date.now()}`, status: 'draft', content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] }] } },
  })
  expect(res.ok()).toBeTruthy()
  contentId = (await res.json()).id as string
  const version = async () => (await (await page.request.get(`/api/v1/content/${contentId}`)).json()).version as number
  const before = await version()

  await gotoHydrated(page, `/admin/content/${contentId}`)
  const card = page.getByTestId('internal-note')
  await card.getByRole('button', { name: 'Add a note' }).click()
  await card.getByLabel('Team note').fill('Please check the prices')
  await card.getByRole('button', { name: 'Save note' }).click()
  await expect(card.getByTestId('internal-note-text')).toHaveText('Please check the prices')
  expect(await version()).toBe(before)

  await page.reload()
  await expect(page.getByTestId('internal-note-text')).toHaveText('Please check the prices', { timeout: 15_000 })
  // The editor still has nothing unsaved.
  await expect(page.getByText('All changes saved')).toBeVisible()
})
