/**
 * E2E for Admin → Starter sites: the page lists the built-in starters and the switch dialog
 * only lets you go ahead once you've ticked that your pages will become drafts. It stops
 * there: actually switching would turn every other spec's published pages into drafts (the
 * switch itself is covered by tests/integration/starters.test.ts).
 */
import { test, expect } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

test.describe('Starter sites', () => {
  test('lists the built-in starters and asks before switching', async ({ page }) => {
    await gotoHydrated(page, '/admin/starters')
    await expect(page.getByRole('heading', { name: 'Starter sites' })).toBeVisible({ timeout: 15_000 })
    for (const id of ['landing', 'blog', 'portfolio', 'blank']) {
      await expect(page.locator(`[data-starter="${id}"]`)).toBeVisible()
    }

    await page.locator('[data-starter="blog"]').getByRole('button', { name: 'Use this starter' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('Nothing is deleted.')).toBeVisible()
    const confirm = dialog.getByTestId('starter-confirm')
    await expect(confirm).toBeDisabled()
    await dialog.getByText('I understand my current pages and posts will become drafts').click()
    await expect(confirm).toBeEnabled()
    await dialog.getByRole('button', { name: 'Not now' }).click()
    await expect(dialog).toBeHidden()
  })

  // Uses only the built-in starters: the catalog may or may not be reachable here.
  test('narrows the list by search and by the category dropdown', async ({ page }) => {
    await gotoHydrated(page, '/admin/starters')
    const blog = page.locator('[data-starter="blog"]')
    const portfolio = page.locator('[data-starter="portfolio"]')
    await expect(blog).toBeVisible({ timeout: 15_000 })

    await page.getByPlaceholder('Search starter sites').fill('blog')
    await expect(blog).toBeVisible()
    await expect(portfolio).toBeHidden()

    await page.getByRole('button', { name: 'Clear' }).click()
    await expect(portfolio).toBeVisible()

    await page.getByRole('combobox', { name: 'Category' }).click()
    await page.getByRole('option', { name: /^Creative & portfolio \(\d+\)$/ }).click()
    await expect(portfolio).toBeVisible()
    await expect(blog).toBeHidden()

    await page.getByPlaceholder('Search starter sites').fill('zzz-no-such-starter')
    await expect(page.getByText('No starter sites match.')).toBeVisible()
    await page.getByRole('button', { name: 'Show them all' }).click()
    await expect(blog).toBeVisible()
  })

  test('is in the admin menu\'s Site group, lit on its own page', async ({ page }) => {
    await gotoHydrated(page, '/admin/starters')
    const lit = page.locator('aside').first().locator('a.nav-active, button.nav-active')
    await expect(lit).toHaveCount(1)
    await expect(lit).toHaveText('Starter sites')
  })
})
