/**
 * Read-only editing and the Canvas Delete key (MYSTUFF content-editor audit B5, B11).
 *
 * - Someone who can't change an item (an author opening another person's draft, a viewer)
 *   saw a "Read-only" notice but could still type in every field; nothing was saved and
 *   there was no warning on leaving. The editors now show the item without letting it be
 *   changed. The server's permission check is covered by the integration tests; here the
 *   item's `canEdit` is set to false on the way in, which is what the page reacts to.
 * - The Canvas listened for Backspace/Delete across the whole admin page, so Backspace on
 *   the Status drop-down deleted the selected block.
 */
import { test, expect, type Page } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

const DESKTOP = { width: 1440, height: 900 }
const ids: string[] = []

test.afterAll(async ({ request }) => {
  for (const id of ids) await request.delete(`/api/v1/content/${id}`)
})

async function create(page: Page, content: unknown): Promise<string> {
  const res = await page.request.post('/api/v1/content', {
    data: { title: 'Read-only test', slug: `readonly-${Date.now()}-${ids.length}`, status: 'draft', content },
  })
  expect(res.ok()).toBeTruthy()
  const id = (await res.json()).id as string
  ids.push(id)
  return id
}

/** Opens the item as someone who may not change it. */
async function openReadOnly(page: Page, id: string) {
  await page.route(`**/api/v1/content/${id}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), canEdit: false } })
  })
  await page.setViewportSize(DESKTOP)
  await gotoHydrated(page, `/admin/content/${id}`)
  await expect(page.getByText('Read-only', { exact: true })).toBeVisible({ timeout: 15_000 })
}

const frameOf = (page: Page) => page.frameLocator('[data-testid="canvas-frame"]')

test('the writing editor shows a read-only item without letting it be changed', async ({ page }) => {
  const id = await create(page, { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Locked words' }] }] })
  await openReadOnly(page, id)

  await expect(page.getByTestId('content-title').locator('input')).toBeDisabled()
  await expect(page.getByLabel('Slug')).toBeDisabled()
  await expect(page.locator('.ProseMirror')).toHaveAttribute('contenteditable', 'false')
  await expect(page.locator('.ProseMirror')).toContainText('Locked words')
  await expect(page.getByRole('button', { name: 'Bold' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Canvas' })).toBeDisabled()
})

test('Canvas shows a read-only page with nothing to add, select or drag', async ({ page }) => {
  const id = await create(page, {
    type: 'canvas',
    blocks: [{ id: 'one', type: 'canvas-text', props: { content: '<p>Locked block</p>', align: 'left' } }],
  })
  await openReadOnly(page, id)

  await expect(page.getByTestId('canvas-readonly')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add block' })).toHaveCount(0)
  await expect(frameOf(page).getByText('Locked block')).toBeVisible({ timeout: 30_000 })
  await frameOf(page).getByText('Locked block').click({ force: true })
  await expect(page.getByTestId('canvas-settings-panel')).toHaveCount(0)
})

test('Backspace on a control outside the editor doesn\'t delete the selected Canvas block', async ({ page }) => {
  const id = await create(page, {
    type: 'canvas',
    blocks: [
      { id: 'one', type: 'canvas-text', props: { content: '<p>First block</p>', align: 'left' } },
      { id: 'two', type: 'canvas-text', props: { content: '<p>Second block</p>', align: 'left' } },
    ],
  })
  await page.setViewportSize(DESKTOP)
  await gotoHydrated(page, `/admin/content/${id}`)
  const blocks = frameOf(page).locator('.group\\/block')
  await expect(blocks.first()).toBeVisible({ timeout: 30_000 })

  await blocks.first().click()
  await expect(page.getByTestId('canvas-settings-panel')).toBeVisible()
  // A control outside the editor (the sidebar folds away while a block is open, so the title).
  await page.getByTestId('content-title').locator('input').focus()
  await page.keyboard.press('End')
  await page.keyboard.press('Backspace')
  await expect(blocks).toHaveCount(2)

  // Inside the page it still works.
  await blocks.first().click()
  await page.keyboard.press('Delete')
  await expect(blocks).toHaveCount(1)
})
