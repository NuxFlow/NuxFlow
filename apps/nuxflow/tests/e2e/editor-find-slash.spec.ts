/**
 * Writing editor: find and replace (content-editor audit F9) and the "/" menu (F10).
 */
import { test, expect, type Page } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

let contentId: string | null = null

test.afterEach(async ({ request }) => {
  if (contentId) await request.delete(`/api/v1/content/${contentId}`, { params: { permanent: '1' } })
  contentId = null
})

async function openPost(page: Page, body: string) {
  const res = await page.request.post('/api/v1/content', {
    data: {
      title: 'Find test',
      slug: `find-${Date.now()}`,
      typeSlug: 'post',
      status: 'draft',
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }] },
    },
  })
  expect(res.ok()).toBeTruthy()
  contentId = (await res.json()).id as string
  await gotoHydrated(page, `/admin/content/${contentId}`)
  const editor = page.locator('.nux-editor-prose')
  await expect(editor).toContainText(body, { timeout: 15_000 })
  return editor
}

test('Ctrl+F finds words in the post and Replace all changes every one', async ({ page }) => {
  const editor = await openPost(page, 'Apple pie and apple tart')
  await editor.locator('p').first().click()
  await page.keyboard.press('ControlOrMeta+f')
  await page.getByRole('textbox', { name: 'Find', exact: true }).fill('apple')
  await expect(page.getByTestId('find-count')).toHaveText('1 of 2')
  await page.getByRole('checkbox', { name: 'Match case' }).check()
  await expect(page.getByTestId('find-count')).toHaveText('1 of 1')
  await page.getByRole('checkbox', { name: 'Match case' }).uncheck()
  await page.getByRole('textbox', { name: 'Replace with' }).fill('pear')
  await page.getByRole('button', { name: 'Replace all' }).click()
  await expect(editor.locator('p').first()).toHaveText('pear pie and pear tart')
  await expect(page.getByTestId('find-count')).toHaveText('No matches')
})

test('typing / at the start of a line lists things to insert, and Enter adds the one picked', async ({ page }) => {
  const editor = await openPost(page, 'Intro')
  await editor.locator('p').first().click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/sub')
  const menu = page.getByTestId('slash-menu')
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('option').first()).toHaveText('Subheading')
  await page.keyboard.press('Enter')
  await expect(menu).toHaveCount(0)
  await page.keyboard.type('Details')
  await expect(editor.locator('h3')).toHaveText('Details')

  // Escape closes the menu and leaves what was typed.
  await page.keyboard.press('Enter')
  await page.keyboard.type('/')
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await page.keyboard.type('x')
  await expect(editor).toContainText('/x')
})
