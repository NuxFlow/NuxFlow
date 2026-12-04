/**
 * A new item opens in its content type's editor (MYSTUFF content-editor audit F8):
 * pages in Canvas, posts in the writing editor, unless Admin → Content types says otherwise.
 */
import { test, expect } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

test('a new page opens in Canvas and a new post in the writing editor', async ({ page }) => {
  await gotoHydrated(page, '/admin/content/new?type=page')
  await expect(page.getByTestId('canvas-frame')).toBeVisible({ timeout: 15_000 })
  // Nothing to save until something is typed.
  await expect(page.getByText('Not saved yet')).toBeVisible()

  await gotoHydrated(page, '/admin/content/new?type=post')
  await expect(page.locator('.ProseMirror').first()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('canvas-frame')).toHaveCount(0)
})

test('a type set to start in Canvas opens its new items there', async ({ page }) => {
  const request = page.request
  const list = await (await request.get('/api/v1/content-types')).json() as { types: Array<{ id: string; slug: string; fields: unknown[] }> }
  const post = list.types.find(t => t.slug === 'post')!
  const set = (startEditor: string) => request.post('/api/v1/content-types', { data: { action: 'update', id: post.id, startEditor } })
  expect((await set('canvas')).ok()).toBeTruthy()
  try {
    await gotoHydrated(page, '/admin/content/new?type=post')
    await expect(page.getByTestId('canvas-frame')).toBeVisible({ timeout: 15_000 })
  }
  finally {
    await set('text')
  }
})
