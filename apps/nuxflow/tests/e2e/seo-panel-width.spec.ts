/**
 * The editor's SEO & Access card stays inside its column with a long SEO title: its
 * <fieldset> needs min-w-0, or it grows to the title's full width (truncate can't work).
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

test('a long SEO title doesn\'t push the SEO card wider than its column', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  const res = await page.request.post('/api/v1/content', {
    data: {
      title: 'Wide SEO test',
      slug: `wide-seo-${Date.now()}`,
      status: 'draft',
      seoTitle: 'NuxFlow — Edge-Native Visual CMS for Nuxt 4 and Cloudflare Workers with a very long title indeed',
      content: { type: 'doc', content: [] },
    },
  })
  expect(res.ok()).toBeTruthy()
  contentId = (await res.json()).id as string

  await gotoHydrated(page, `/admin/content/${contentId}`)
  const preview = page.getByText('Search preview')
  await expect(preview).toBeVisible({ timeout: 15_000 })
  const { inner, outer } = await preview.evaluate((el) => {
    const fieldset = el.closest('fieldset')!
    const card = fieldset.parentElement!
    return { inner: fieldset.getBoundingClientRect().right, outer: card.getBoundingClientRect().right }
  })
  expect(inner).toBeLessThanOrEqual(outer)
})
