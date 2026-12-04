/**
 * The featured image's alt text and focal point (content-editor audit F7).
 */
import { test, expect } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

let contentId: string | null = null

test.afterEach(async ({ request }) => {
  if (contentId) await request.delete(`/api/v1/content/${contentId}`, { params: { permanent: '1' } })
  contentId = null
})

// A tiny inline picture, so nothing has to be uploaded.
const IMAGE = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="40" height="20"%3E%3Crect width="40" height="20" fill="%23c33"/%3E%3C/svg%3E'

test('the featured image keeps its alt text and focal point, and the page uses them', async ({ page }) => {
  const slug = `featured-${Date.now()}`
  const res = await page.request.post('/api/v1/content', {
    data: {
      title: 'Featured test', slug, typeSlug: 'post', status: 'published',
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }] },
      ogImage: IMAGE,
    },
  })
  expect(res.ok()).toBeTruthy()
  contentId = (await res.json()).id as string

  await gotoHydrated(page, `/admin/content/${contentId}`)
  const alt = page.getByRole('textbox', { name: 'Featured image alt text' })
  await expect(alt).toBeVisible({ timeout: 15_000 })
  await alt.fill('A red door')
  // Click near the top-left corner of the preview.
  const preview = page.getByTestId('featured-focal')
  const box = (await preview.boundingBox())!
  await preview.click({ position: { x: box.width * 0.2, y: box.height * 0.25 } })
  await page.getByRole('button', { name: 'Update' }).click()

  await expect.poll(async () => {
    const item = await (await page.request.get(`/api/v1/content/${contentId}`)).json()
    return item.settings?.featuredImage
  }, { timeout: 15_000 }).toMatchObject({ alt: 'A red door', focalX: 20, focalY: 25 })

  await page.goto(`/${slug}`)
  const img = page.locator('main img[alt="A red door"]').first()
  await expect(img).toBeVisible()
  await expect(img).toHaveCSS('object-position', '20% 25%')
})
