/**
 * "Generate content with AI" in the writing editor (MYSTUFF content-editor audit B6).
 *
 * The AI's text used to go straight into the post; on a published post autosave then made
 * it live 10 seconds later, before anyone had read it. It's now shown in the modal first
 * and only Insert adds it. The AI reply is faked here, so no provider is needed.
 */
import { test, expect } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

let contentId: string

test.beforeEach(async ({ request }) => {
  const res = await request.post('/api/v1/content', {
    data: {
      title: 'AI text test',
      slug: `ai-text-${Date.now()}`,
      status: 'draft',
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'My own words' }] }] },
    },
  })
  expect(res.ok()).toBeTruthy()
  contentId = (await res.json()).id
})

test.afterEach(async ({ request }) => {
  await request.delete(`/api/v1/content/${contentId}`)
})

test('the AI draft is shown first, and only Insert adds it to the post', async ({ page }) => {
  let calls = 0
  await page.route('**/api/v1/ai/generate-content', async (route) => {
    calls++
    await route.fulfill({
      json: { html: `<h2>Draft heading ${calls}</h2><p>Draft body</p><script>window.__aiScriptRan = true</script>` },
    })
  })

  await gotoHydrated(page, `/admin/content/${contentId}`)
  const prose = page.locator('.ProseMirror')
  await expect(prose).toContainText('My own words', { timeout: 15_000 })

  await page.getByRole('button', { name: 'Generate content with AI' }).click()
  await page.getByPlaceholder(/An introduction to Cloudflare Workers/).fill('A short note about our opening hours')
  await page.getByRole('button', { name: 'Generate', exact: true }).click()

  const draft = page.getByTestId('ai-text-draft')
  await expect(draft).toContainText('Draft heading 1')
  await expect(draft.locator('script')).toHaveCount(0)
  // Nothing in the post yet.
  await expect(prose).not.toContainText('Draft body')

  await draft.getByRole('button', { name: 'Try again' }).click()
  await expect(draft).toContainText('Draft heading 2')

  await page.getByTestId('ai-text-insert').click()
  await expect(prose).toContainText('Draft heading 2')
  await expect(prose).toContainText('My own words')
  expect(await page.evaluate(() => (window as { __aiScriptRan?: boolean }).__aiScriptRan)).toBeUndefined()
})
