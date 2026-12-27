/**
 * E2E tests for objecting to the site's own visitor statistics (UK PECR): "Cookie settings"
 * is on every page even with no cookie banner, its switch stops the page-view beacons, and
 * the choice is remembered. Needs the AE binding (CI adds it); skipped without it.
 */
import { test, expect, type Page } from '@playwright/test'
import { gotoHydrated } from './helpers'

/** Resolves true if a page view is sent while `go` runs (and shortly after). */
async function sendsView(page: Page, go: () => Promise<unknown>): Promise<boolean> {
  const sent = page.waitForRequest(r => r.url().endsWith('/_nuxflow/view'), { timeout: 4_000 }).then(() => true, () => false)
  await go()
  return sent
}

test('a visitor can switch visitor statistics off, and back on', async ({ browser }) => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'cf-ipcountry': 'GB' } })
  const page = await context.newPage()
  const site = await (await context.request.get('/api/public/site')).json() as { pageViews: boolean }
  test.skip(!site.pageViews, 'No Analytics Engine binding, so no views are counted')

  expect(await sendsView(page, () => gotoHydrated(page, '/'))).toBe(true)
  const panel = page.getByTestId('cookie-banner')
  await expect(panel).toHaveCount(0)

  const link = page.locator('footer a[href$="#cookie-settings"]')
  await link.click()
  await expect(panel.getByTestId('visitor-stats')).toBeChecked()
  // No banner applies here, so there's nothing about marketing to choose.
  await expect(panel.getByLabel(/Marketing/)).toHaveCount(0)
  await panel.getByTestId('visitor-stats').uncheck()
  await panel.getByRole('button', { name: 'Save choices' }).click()
  await expect(panel).toHaveCount(0)

  expect(await sendsView(page, () => gotoHydrated(page, '/blog'))).toBe(false)

  await link.click()
  await expect(panel.getByTestId('visitor-stats')).not.toBeChecked()
  await panel.getByTestId('visitor-stats').check()
  await panel.getByRole('button', { name: 'Save choices' }).click()
  expect(await sendsView(page, () => gotoHydrated(page, '/'))).toBe(true)
  expect((await context.cookies()).some(c => c.name === 'nuxflow_consent')).toBe(false)
  await context.close()
})
