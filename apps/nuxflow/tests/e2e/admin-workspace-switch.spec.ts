import { test, expect } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

/**
 * Site Admin ↔ Server Admin. Both pages used to wait for all their data, one request after
 * another, before anything on screen changed, so the switch felt stuck. Here the data never
 * arrives until the test lets it, and the new page must show anyway.
 */
test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

test('switching workspace shows the new page before its data arrives', async ({ page }) => {
  await gotoHydrated(page, '/admin')

  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  for (const url of ['**/api/v1/admin/sites', '**/api/v1/stats', '**/api/v1/homepage']) {
    await page.route(url, async (route) => {
      await held
      await route.continue()
    })
  }

  await page.getByRole('button', { name: 'Server Admin' }).click()
  await expect(page.getByRole('heading', { name: 'All sites' })).toBeVisible()
  await expect(page.getByTestId('admin-loading')).toBeVisible()

  await page.getByRole('button', { name: 'Site Admin' }).click()
  await expect(page).toHaveURL(/\/admin$/)
  await expect(page.getByRole('heading', { name: 'Quick actions' })).toBeVisible()

  release()
  await page.getByRole('button', { name: 'Server Admin' }).click()
  await expect(page.getByRole('button', { name: /^delete /i }).first()).toBeVisible()
  await expect(page.getByTestId('admin-loading')).toHaveCount(0)
})
