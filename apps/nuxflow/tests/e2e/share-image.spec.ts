/**
 * Automatic share images (SEO audit C3): a published page with no image of its own gets
 * og:image /_nuxflow/og/<id>.png, which the Worker draws as a real PNG (satori + resvg,
 * WebAssembly bundled as Worker modules — this only works in the Worker build).
 */
import { test, expect } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

let contentId: string | null = null

test.afterEach(async ({ request }) => {
  if (contentId) await request.delete(`/api/v1/content/${contentId}`, { params: { permanent: '1' } })
  contentId = null
})

test('a page without an image shares a drawn picture of its title', async ({ page, request }) => {
  const stamp = Date.now()
  const slug = `share-image-${stamp}`
  const res = await page.request.post('/api/v1/content', {
    data: { title: `Ten things about sourdough ${stamp}`, slug, typeSlug: 'post', status: 'published', excerpt: 'Slow-proved loaves, a hungry starter and a very hot oven.', content: { type: 'doc', content: [] } },
  })
  expect(res.ok()).toBeTruthy()
  contentId = (await res.json()).id as string

  const pageData = await (await request.get(`/api/public/pages/${slug}`)).json() as { autoShareImage: string | null }
  expect(pageData.autoShareImage).toMatch(new RegExp(String.raw`^/_nuxflow/og/${contentId}\.png\?v=[0-9a-z]+$`))

  await page.goto(`/${slug}`)
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', new RegExp(String.raw`/_nuxflow/og/${contentId}\.png`))

  const png = await request.get(pageData.autoShareImage!)
  expect(png.status()).toBe(200)
  expect(png.headers()['content-type']).toBe('image/png')
  const body = await png.body()
  expect([...body.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
  expect(body.length).toBeGreaterThan(5000)

  // Any other version is not drawn.
  expect((await request.get(`/_nuxflow/og/${contentId}.png?v=zzz`)).status()).toBe(404)
})
