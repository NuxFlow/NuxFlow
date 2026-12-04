/**
 * Writing editor toolbar (content-editor audit F11, F12): link options and Clear formatting.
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

type Mark = { type: string, attrs?: Record<string, unknown> }
type Node = { type: string, text?: string, marks?: Mark[], content?: Node[] }

test('a link can be sponsored and shown as a button, and Clear formatting takes styling off', async ({ page }) => {
  const res = await page.request.post('/api/v1/content', {
    data: {
      title: 'Toolbar test',
      slug: `toolbar-${Date.now()}`,
      typeSlug: 'post',
      status: 'draft',
      content: { type: 'doc', content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Buy here' }] },
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Loud', marks: [{ type: 'bold' }] }] },
      ] },
    },
  })
  expect(res.ok()).toBeTruthy()
  contentId = (await res.json()).id as string
  const stored = async () => (await (await page.request.get(`/api/v1/content/${contentId}`)).json()).content as Node

  await gotoHydrated(page, `/admin/content/${contentId}`)
  const editor = page.locator('.nux-editor-prose')
  await expect(editor).toContainText('Buy here', { timeout: 15_000 })

  await editor.locator('p', { hasText: 'Buy here' }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Shift+Home')
  await page.getByRole('button', { name: 'Link', exact: true }).click()
  await page.getByRole('textbox', { name: 'Link to' }).fill('https://shop.example.com')
  await page.getByTestId('link-sponsored').check()
  await page.getByTestId('link-button').check()
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(editor.locator('a.nux-button')).toHaveText('Buy here')

  await editor.locator('h2', { hasText: 'Loud' }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Shift+Home')
  await page.getByRole('button', { name: 'Clear formatting' }).click()
  await expect(editor.locator('h2')).toHaveCount(0)
  await expect(editor.locator('strong')).toHaveCount(0)

  await page.keyboard.press('ControlOrMeta+s')
  await expect.poll(async () => {
    const doc = await stored()
    const link = doc.content?.[0]?.content?.find(n => n.marks?.some(m => m.type === 'link'))?.marks?.find(m => m.type === 'link')
    return { rel: link?.attrs?.rel, cls: link?.attrs?.class, second: doc.content?.[1]?.type, marks: doc.content?.[1]?.content?.[0]?.marks ?? [] }
  }, { timeout: 15_000 }).toEqual({ rel: 'sponsored', cls: 'nux-button', second: 'paragraph', marks: [] })
})
