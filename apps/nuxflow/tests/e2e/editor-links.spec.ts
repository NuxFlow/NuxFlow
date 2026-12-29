import { test, expect, type Locator, type Page } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

const EMAIL_LINK = '<p>Write to <a href="mailto:privacy@example.com">privacy@example.com</a></p>'

/**
 * The post editor's link box takes a site path (not only https://), and a link opens in
 * the same tab unless "New tab" is ticked.
 */

/** Select a link's whole text and type over it. */
async function retypeWhole(page: Page, link: Locator, text: string) {
  await link.evaluate(el => window.getSelection()!.selectAllChildren(el))
  await page.keyboard.type(text)
}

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
  await page.getByRole('button', { name: 'Edit link' }).click()
  await linkTo.fill('https://example.org')
  await page.getByLabel('New tab').check()
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(editor.locator('a[href="https://example.org"]')).toHaveAttribute('target', '_blank')

  // Words that aren't an address are refused.
  await page.getByRole('button', { name: 'Edit link' }).click()
  await linkTo.fill('not a link at all')
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page.getByText(/Use a site path like \/about|Pick one of the pages below/)).toBeVisible()
})

test('shows where a link goes, and an email link follows its text', async ({ page }) => {
  await gotoHydrated(page, '/admin/content/new?type=post')
  const editor = page.locator('.ProseMirror').first()
  await expect(editor).toBeVisible({ timeout: 30_000 })
  await editor.click()
  await page.keyboard.type('Write to privacy@example.com today')
  const link = editor.locator('a')
  await expect(link).toHaveAttribute('href', 'mailto:privacy@example.com')

  const target = page.getByTestId('link-target')
  await expect(target).toBeHidden()
  await link.click()
  await expect(target).toContainText('mailto:privacy@example.com')

  await retypeWhole(page, link, 'privacy@example.org')
  await expect(link).toHaveText('privacy@example.org')
  await expect(link).toHaveAttribute('href', 'mailto:privacy@example.org')

  await target.getByRole('button', { name: 'Edit' }).click()
  await expect(page.getByRole('textbox', { name: 'Link to' })).toHaveValue('mailto:privacy@example.org')
  await expect(target).toBeHidden()
})

test('a Canvas text block does the same', async ({ page, request }) => {
  const res = await request.post('/api/v1/content', {
    data: {
      title: 'Email link test', slug: `email-link-${Date.now()}`, status: 'draft',
      content: { type: 'canvas', blocks: [{ id: 'text', type: 'canvas-text', props: { content: EMAIL_LINK, align: 'left' } }] },
    },
  })
  expect(res.ok()).toBeTruthy()
  const { id } = await res.json()

  await gotoHydrated(page, `/admin/content/${id}`)
  await page.frameLocator('[data-testid="canvas-frame"]').locator('.group\\/block').first().click()
  const panel = page.getByTestId('canvas-settings-panel')
  const link = panel.locator('.ProseMirror a')
  await link.click()
  await expect(panel.getByRole('button', { name: 'Edit link' })).toBeVisible()
  await expect(panel.getByTestId('link-target')).toContainText('mailto:privacy@example.com')

  await retypeWhole(page, link, 'privacy@example.org')
  await expect(link).toHaveAttribute('href', 'mailto:privacy@example.org')

  await panel.getByTestId('link-target').getByRole('button', { name: 'Edit' }).click()
  await panel.getByRole('textbox', { name: 'Link to' }).fill('/contact')
  await panel.getByRole('button', { name: 'Apply' }).click()
  await expect(link).toHaveAttribute('href', '/contact')
  await request.delete(`/api/v1/content/${id}?permanent=1`)
})
