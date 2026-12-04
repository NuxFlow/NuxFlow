/**
 * Unsaved work kept in the browser (content-editor audit F2): typing that hasn't been
 * saved yet is offered back when the page is opened again.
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

test('changes not saved yet are offered back, and a save clears them', async ({ page, context }) => {
  const res = await page.request.post('/api/v1/content', {
    data: { title: 'Kept title', slug: `local-backup-${Date.now()}`, status: 'draft', content: { type: 'doc', content: [] } },
  })
  expect(res.ok()).toBeTruthy()
  contentId = (await res.json()).id as string

  await gotoHydrated(page, `/admin/content/${contentId}`)
  const title = page.getByTestId('content-title').locator('input')
  await expect(title).toHaveValue('Kept title', { timeout: 15_000 })
  await title.fill('Typed but not saved')
  // Kept a second after typing; autosave would take 10 s.
  await page.waitForTimeout(2_000)

  const second = await context.newPage()
  await gotoHydrated(second, `/admin/content/${contentId}`)
  const secondTitle = second.getByTestId('content-title').locator('input')
  await expect(secondTitle).toHaveValue('Kept title', { timeout: 15_000 })
  await expect(second.getByTestId('backup-offer')).toBeVisible()
  await second.getByRole('button', { name: 'Restore them' }).click()
  await expect(secondTitle).toHaveValue('Typed but not saved')
  await expect(second.getByTestId('backup-offer')).toHaveCount(0)
  await second.close()

  // Saving clears the copy: opening again offers nothing.
  await page.keyboard.press('ControlOrMeta+s')
  await expect(page.getByText(/^Saved /).first()).toBeVisible({ timeout: 15_000 })
  const third = await context.newPage()
  await gotoHydrated(third, `/admin/content/${contentId}`)
  await expect(third.getByTestId('content-title').locator('input')).toHaveValue('Typed but not saved', { timeout: 15_000 })
  await expect(third.getByTestId('backup-offer')).toHaveCount(0)
  await third.close()
})
