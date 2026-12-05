import { test, expect, request as playwrightRequest, type APIRequestContext, type Page } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

/**
 * Redirect rules met through in-app navigation (a menu link to a renamed page's old slug):
 * the page API used to answer with a 301 that the browser's fetch silently followed to the
 * target's HTML, so the visitor got a broken page instead of the new address.
 */

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:8787'
const run = Date.now().toString(36)
const targetSlug = `redirect-target-${run}`
const startSlug = `redirect-start-${run}`
const oldPath = `/old-address-${run}`
let admin: APIRequestContext
const created: { content: string[]; redirects: string[] } = { content: [], redirects: [] }

test.beforeAll(async () => {
  admin = await playwrightRequest.newContext({ baseURL: BASE_URL, storageState: ADMIN_STORAGE_STATE_PATH })
  for (const [slug, text] of [[targetSlug, 'REDIRECT-TARGET-BODY'], [startSlug, 'Start here']]) {
    const res = await admin.post('/api/v1/content', {
      data: { title: text, slug, status: 'published', content: { type: 'canvas', blocks: [{ id: 'a', type: 'canvas-text', props: { content: `<p>${text}</p>` } }] } },
    })
    expect(res.ok(), await res.text()).toBe(true)
    created.content.push((await res.json() as { id: string }).id)
  }
  const res = await admin.post('/api/v1/redirects', { data: { from: oldPath, to: `/${targetSlug}`, statusCode: 301 } })
  expect(res.ok(), await res.text()).toBe(true)
  created.redirects.push((await res.json() as { id: string }).id)
})

test.afterAll(async () => {
  for (const id of created.redirects) await admin.delete(`/api/v1/redirects/${id}`)
  for (const id of created.content) await admin.delete(`/api/v1/content/${id}?permanent=1`)
  await admin.dispose()
})

/** In-app navigation, as a menu or button link does it. */
async function routerPush(page: Page, to: string) {
  await page.evaluate((path) => {
    const app = (document.querySelector('#__nuxt') as unknown as { __vue_app__: { config: { globalProperties: { $router: { push: (p: string) => Promise<unknown> } } } } }).__vue_app__
    return app.config.globalProperties.$router.push(path)
  }, to)
}

test('in-app navigation to an old address lands on the new page', async ({ page }) => {
  await gotoHydrated(page, `/${startSlug}`)
  await routerPush(page, `${oldPath}?ref=menu`)
  await expect(page).toHaveURL(new RegExp(`/${targetSlug}\\?ref=menu$`))
  await expect(page.getByText('REDIRECT-TARGET-BODY')).toBeVisible()
})

test('a full page load of an old address still gets a real 301', async ({ request }) => {
  const res = await request.get(oldPath, { maxRedirects: 0 })
  expect(res.status()).toBe(301)
  expect(res.headers().location).toContain(`/${targetSlug}`)
})
