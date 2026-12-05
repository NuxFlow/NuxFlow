/**
 * Editor → SEO panel → Internal links (SEO audit C8): a published page about the same
 * topic is suggested as a page to link to, and as a page that could link here.
 */
import { test, expect } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

const created: string[] = []

test.afterEach(async ({ request }) => {
  for (const id of created.splice(0)) await request.delete(`/api/v1/content/${id}`, { params: { permanent: '1' } })
})

test('suggests related pages in the editor', async ({ page }) => {
  const stamp = Date.now()
  const topic = `zephyrine${stamp}`
  const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
  const make = async (title: string, text: string) => {
    const res = await page.request.post('/api/v1/content', {
      data: { title, slug: `link-ideas-${title.toLowerCase().replace(/\W+/g, '-')}-${stamp}`, typeSlug: 'post', status: 'published', focusKeyword: topic, content: doc(text) },
    })
    expect(res.ok()).toBeTruthy()
    const id = (await res.json()).id as string
    created.push(id)
    return id
  }
  const mainId = await make('Main page', `All about ${topic} here.`)
  await make('Other page', `Another page that mentions ${topic} in passing.`)

  await gotoHydrated(page, `/admin/content/${mainId}`)
  const panel = page.getByTestId('link-ideas')
  await panel.getByRole('button', { name: 'Find link ideas' }).click()
  await expect(panel.getByText('Other page').first()).toBeVisible({ timeout: 15_000 })
  await expect(panel.getByText('Link to these pages')).toBeVisible()
  await expect(panel.getByText('Pages that could link here')).toBeVisible()
})
