/**
 * Editing a live page (MYSTUFF content-editor audit B1, plan 21-live-page-drafts.md).
 *
 * Every save on a published page used to go straight onto the site. Now it goes to a
 * working copy: visitors see the old page until Update, and Discard throws the copy away.
 */
import { test, expect, type Page } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

let contentId: string | null = null
let slug = ''

test.beforeEach(async ({ request }) => {
  slug = `live-draft-${Date.now()}`
  const res = await request.post('/api/v1/content', {
    data: {
      title: 'Live title',
      slug,
      status: 'published',
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Live words' }] }] },
    },
  })
  expect(res.ok()).toBeTruthy()
  contentId = (await res.json()).id as string
})

test.afterEach(async ({ request }) => {
  if (contentId) await request.delete(`/api/v1/content/${contentId}`)
  contentId = null
})

async function liveTitle(page: Page): Promise<string> {
  const res = await page.request.get(`/api/public/pages/${slug}`)
  return (await res.json()).title as string
}

async function saveWithShortcut(page: Page) {
  await page.keyboard.press('ControlOrMeta+s')
  await expect(page.getByTestId('changes-not-live').first()).toBeVisible({ timeout: 15_000 })
}

test('changes to a live page stay off the site until Update', async ({ page }) => {
  await gotoHydrated(page, `/admin/content/${contentId}`)
  const title = page.getByTestId('content-title').locator('input')
  await expect(title).toHaveValue('Live title', { timeout: 15_000 })
  await expect(page.getByTestId('live-page-note')).toContainText('This page is live')
  await expect(page.getByTestId('publish-button')).toHaveText('Update')

  await title.fill('Working title')
  await saveWithShortcut(page)
  await expect(page.getByTestId('live-page-note')).toContainText('Changes not live yet')
  expect(await liveTitle(page)).toBe('Live title')

  // Still there after a reload, and the editor shows the working copy, not the live page.
  await gotoHydrated(page, `/admin/content/${contentId}`)
  await expect(title).toHaveValue('Working title', { timeout: 15_000 })
  await expect(page.getByTestId('live-page-note')).toContainText('Changes not live yet')

  await page.getByTestId('publish-button').click()
  await expect(page.getByTestId('live-page-note')).toContainText('This page is live', { timeout: 15_000 })
  expect(await liveTitle(page)).toBe('Working title')
  await expect(page.getByTestId('discard-changes')).toHaveCount(0)
})

test('Discard changes goes back to the live page', async ({ page }) => {
  await gotoHydrated(page, `/admin/content/${contentId}`)
  const title = page.getByTestId('content-title').locator('input')
  await expect(title).toHaveValue('Live title', { timeout: 15_000 })

  await title.fill('Something I will throw away')
  await saveWithShortcut(page)

  await page.getByTestId('discard-changes').click()
  await page.getByRole('button', { name: 'Discard changes' }).last().click()
  await expect(title).toHaveValue('Live title', { timeout: 15_000 })
  await expect(page.getByTestId('discard-changes')).toHaveCount(0)
  expect(await liveTitle(page)).toBe('Live title')
})

test('Update asks before replacing a live page someone else changed', async ({ page }) => {
  await gotoHydrated(page, `/admin/content/${contentId}`)
  const title = page.getByTestId('content-title').locator('input')
  await expect(title).toHaveValue('Live title', { timeout: 15_000 })

  await title.fill('My version')
  await saveWithShortcut(page)
  // Someone else changes the live page (here, straight through the API).
  const other = await page.request.patch(`/api/v1/content/${contentId}`, { data: { excerpt: 'Changed elsewhere' } })
  expect(other.ok()).toBeTruthy()

  await page.getByTestId('publish-button').click()
  await expect(page.getByText('The live page has changed')).toBeVisible({ timeout: 15_000 })
  expect(await liveTitle(page)).toBe('Live title')
  await page.getByRole('button', { name: 'Replace with my version' }).click()
  await expect(page.getByTestId('live-page-note')).toContainText('This page is live', { timeout: 15_000 })
  expect(await liveTitle(page)).toBe('My version')
})

test('Preview on a live page shows the unpublished changes', async ({ page, context }) => {
  await gotoHydrated(page, `/admin/content/${contentId}`)
  const title = page.getByTestId('content-title').locator('input')
  await expect(title).toHaveValue('Live title', { timeout: 15_000 })
  // Nothing waiting: View is enough, so there's no Preview.
  await expect(page.getByTestId('preview-button')).toHaveCount(0)

  await title.fill('Previewed changes')
  await saveWithShortcut(page)

  const [tab] = await Promise.all([
    context.waitForEvent('page'),
    page.getByTestId('preview-button').click(),
  ])
  await tab.waitForLoadState()
  await expect(tab.getByRole('heading', { name: 'Previewed changes' }).first()).toBeVisible({ timeout: 15_000 })
  await tab.close()
  // Visitors (no preview cookie, which this browser now has) still see the live page.
  await context.clearCookies({ name: '__nuxflow_preview' })
  expect(await liveTitle(page)).toBe('Live title')
})
