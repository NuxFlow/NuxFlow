/**
 * E2E tests for Settings → Appearance → Show footer: on every page, only on pages without a
 * Canvas Footer block, or never. Wherever the built-in footer is hidden, its "Cookie
 * settings" link must be replaced by the corner button.
 */
import { test, expect, type Browser } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

const slug = `own-footer-${Date.now()}`
let contentId: string

async function setSettings(browser: Browser, settings: Record<string, unknown>) {
  const context = await browser.newContext({ storageState: ADMIN_STORAGE_STATE_PATH })
  const res = await context.request.patch('/api/v1/settings', { data: { settings } })
  expect(res.ok()).toBe(true)
  await context.close()
}

/** A visitor who has already answered the cookie banner, so "Cookie settings" has to be offered. */
async function visitor(browser: Browser) {
  const context = await browser.newContext()
  const page = await context.newPage()
  await gotoHydrated(page, '/blog')
  await page.getByTestId('cookie-banner').getByRole('button', { name: 'Reject optional' }).click()
  await expect(page.getByTestId('cookie-banner')).toHaveCount(0)
  return {
    context,
    page,
    builtIn: page.locator('footer:has(a[href$="#cookie-settings"])'),
    own: page.locator('footer.canvas-footer'),
    pill: page.locator('[data-nuxflow-cookie-pill]'),
  }
}

test.describe.serial('Show footer', () => {
  test.beforeAll(async ({ browser }) => {
    await setSettings(browser, { 'privacy.cookie_banner': { mode: 'always' } })
    const context = await browser.newContext({ storageState: ADMIN_STORAGE_STATE_PATH })
    const res = await context.request.post('/api/v1/content', {
      data: {
        title: 'Own footer',
        slug,
        status: 'published',
        content: { type: 'canvas', blocks: [{ id: 'f', type: 'canvas-footer', props: { col1Links: '[{"label":"Blog","url":"/blog"}]' } }] },
      },
    })
    expect(res.ok()).toBe(true)
    contentId = (await res.json()).id
    await context.close()
  })

  test.afterAll(async ({ browser }) => {
    await setSettings(browser, { 'privacy.cookie_banner': null, 'frontend.footer_mode': null })
    const context = await browser.newContext({ storageState: ADMIN_STORAGE_STATE_PATH })
    await context.request.delete(`/api/v1/content/${contentId}?permanent=1`)
    await context.close()
  })

  test('chosen in Settings → Appearance: only on pages without a Footer block', async ({ browser }) => {
    const admin = await browser.newContext({ storageState: ADMIN_STORAGE_STATE_PATH })
    const settings = await admin.newPage()
    await gotoHydrated(settings, '/admin/settings?tab=Appearance')
    await settings.getByTestId('footer-mode').click()
    await settings.getByRole('option', { name: 'Only on pages without a Footer block' }).click()
    const saved = settings.waitForResponse(r => r.url().endsWith('/api/v1/settings') && r.request().method() === 'PATCH')
    await settings.getByRole('button', { name: 'Save changes' }).first().click()
    expect((await saved).ok()).toBe(true)
    await admin.close()

    const { context, page, builtIn, own, pill } = await visitor(browser)
    await expect(builtIn).toBeVisible()
    await expect(pill).toHaveCount(0)

    await gotoHydrated(page, `/${slug}`)
    await expect(own).toBeVisible()
    await expect(builtIn).toBeHidden()
    await expect(pill).toBeVisible()
    await pill.click()
    await expect(page.getByTestId('cookie-banner')).toBeVisible()
    await context.close()
  })

  test('never, and on every page', async ({ browser }) => {
    await setSettings(browser, { 'frontend.footer_mode': 'never' })
    const hidden = await visitor(browser)
    await expect(hidden.builtIn).toHaveCount(0)
    await expect(hidden.pill).toBeVisible()
    await hidden.context.close()

    await setSettings(browser, { 'frontend.footer_mode': 'always' })
    const shown = await visitor(browser)
    await gotoHydrated(shown.page, `/${slug}`)
    await expect(shown.own).toBeVisible()
    await expect(shown.builtIn).toBeVisible()
    await expect(shown.pill).toHaveCount(0)
    await shown.context.close()
  })
})
