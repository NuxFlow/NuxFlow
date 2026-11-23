/**
 * E2E tests for the cookie banner (Settings → Cookies): with custom code on the site, a
 * visitor outside the UK/EU gets the code straight away and no banner; a UK visitor's code
 * waits, "Reject optional" keeps it off, "Accept all" runs it, and "Cookie settings" brings
 * the banner back so consent can be taken back again (which reloads the page).
 *
 * The visitor's country comes from the cf-ipcountry header, as on Cloudflare.
 */
import { test, expect, type Browser } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

const TAG = '<meta name="nuxflow-e2e-consent" content="on">'
const meta = 'meta[name="nuxflow-e2e-consent"]'

async function setSettings(browser: Browser, settings: Record<string, unknown>) {
  const context = await browser.newContext({ storageState: ADMIN_STORAGE_STATE_PATH })
  const res = await context.request.patch('/api/v1/settings', { data: { settings } })
  expect(res.ok()).toBe(true)
  await context.close()
}

test.describe.serial('Cookie banner', () => {
  test.beforeAll(async ({ browser }) => {
    await setSettings(browser, { 'appearance.custom_head_html': TAG, 'privacy.cookie_banner': { mode: 'auto', codeWaitsForConsent: true } })
  })
  test.afterAll(async ({ browser }) => {
    await setSettings(browser, { 'appearance.custom_head_html': null, 'privacy.cookie_banner': null })
  })

  test('outside the UK and EU: no banner, the code loads at once', async ({ browser }) => {
    const context = await browser.newContext({ extraHTTPHeaders: { 'cf-ipcountry': 'US' } })
    const page = await context.newPage()
    await gotoHydrated(page, '/')
    await expect(page.locator(meta)).toHaveCount(1)
    await page.waitForTimeout(1_000)
    await expect(page.getByTestId('cookie-banner')).toHaveCount(0)
    await context.close()
  })

  test('a UK visitor chooses, and can change their mind', async ({ browser }) => {
    const context = await browser.newContext({ extraHTTPHeaders: { 'cf-ipcountry': 'GB' } })
    const page = await context.newPage()
    await gotoHydrated(page, '/')
    const banner = page.getByTestId('cookie-banner')
    await expect(banner).toBeVisible({ timeout: 15_000 })
    await expect(page.locator(meta)).toHaveCount(0)

    // Rejecting is one click, like accepting, and the code stays off.
    await banner.getByRole('button', { name: 'Reject optional' }).click()
    await expect(banner).toHaveCount(0)
    await expect(page.locator(meta)).toHaveCount(0)

    // "Cookie settings" brings it back; accepting runs the code without a reload.
    await page.locator('a[href$="#cookie-settings"]').first().click()
    await expect(banner).toBeVisible()
    await banner.getByRole('button', { name: 'Accept all' }).click()
    await expect(page.locator(meta)).toHaveCount(1)

    // The choice is remembered on the next page.
    await gotoHydrated(page, '/blog')
    await expect(page.locator(meta)).toHaveCount(1)
    await expect(banner).toHaveCount(0)

    // Taking consent back reloads the page without the code.
    await page.locator('a[href$="#cookie-settings"]').first().click()
    await banner.getByRole('button', { name: 'Reject optional' }).click()
    await page.waitForLoadState('load')
    await expect(page.locator(meta)).toHaveCount(0)
    await context.close()
  })

  test('“Choose” lets a visitor allow analytics only', async ({ browser }) => {
    const context = await browser.newContext({ extraHTTPHeaders: { 'cf-ipcountry': 'DE' } })
    const page = await context.newPage()
    await gotoHydrated(page, '/')
    const banner = page.getByTestId('cookie-banner')
    await banner.getByRole('button', { name: 'Choose' }).click()
    await banner.getByLabel(/Analytics/).check()
    await banner.getByRole('button', { name: 'Save choices' }).click()
    await expect(banner).toHaveCount(0)
    await expect(page.locator(meta)).toHaveCount(1)
    const cookies = await context.cookies()
    const value = JSON.parse(decodeURIComponent(cookies.find(c => c.name === 'nuxflow_consent')!.value))
    expect(value).toMatchObject({ analytics: true, marketing: false })
    await context.close()
  })
})
