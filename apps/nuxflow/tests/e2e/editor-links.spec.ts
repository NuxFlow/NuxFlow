import { test, expect } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

/**
 * The post editor's link box takes a site path (not only https://), and a link opens in
 * the same tab unless "New tab" is ticked.
 */

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

test('links to a site path in the same tab, and to a new tab when ticked', async ({ page }) => {
  await gotoHydrated(page, '/admin/content/new?type=post')
  const editor = page.locator('.ProseMirror').first()
  await expect(editor).toBeVisible({ timeout: 30_000 })
  await editor.click()
  await page.keyboard.type('About us')
  await page.keyboard.press('ControlOrMeta+A')

  await page.getByRole('button', { name: 'Link', exact: true }).click()
  const linkTo = page.getByRole('textbox', { name: 'Link to' })
  await linkTo.fill('/about')
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(editor.locator('a[href="/about"]')).toBeVisible()
  await expect(editor.locator('a[href="/about"]')).not.toHaveAttribute('target', '_blank')

  // Same text, now to another site in a new tab.
  await editor.locator('a[href="/about"]').click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.getByRole('button', { name: 'Link', exact: true }).click()
  await linkTo.fill('https://example.org')
  await page.getByLabel('New tab').check()
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(editor.locator('a[href="https://example.org"]')).toHaveAttribute('target', '_blank')

  // Words that aren't an address are refused.
  await page.getByRole('button', { name: 'Link', exact: true }).click()
  await linkTo.fill('not a link at all')
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page.getByText(/Use a site path like \/about|Pick one of the pages below/)).toBeVisible()
})
