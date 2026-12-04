/**
 * "Take down on" in the editor (content-editor audit F6).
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

test('a take-down date set on a live page is saved by Update', async ({ page }) => {
  const res = await page.request.post('/api/v1/content', {
    data: { title: 'Summer offer', slug: `offer-${Date.now()}`, typeSlug: 'post', status: 'published', content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] }] } },
  })
  expect(res.ok()).toBeTruthy()
  contentId = (await res.json()).id as string
  const stored = async () => (await (await page.request.get(`/api/v1/content/${contentId}`)).json()).unpublishAt as string | null

  await gotoHydrated(page, `/admin/content/${contentId}`)
  const next = new Date(Date.now() + 3 * 86_400_000)
  const local = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}T10:00`
  await page.getByLabel('Take down on', { exact: true }).fill(local)
  await page.getByTestId('publish-button').click()
  await expect.poll(stored, { timeout: 15_000 }).not.toBeNull()

  await page.getByRole('button', { name: 'Remove the take-down date' }).click()
  await page.getByTestId('publish-button').click()
  await expect.poll(stored, { timeout: 15_000 }).toBeNull()
})
