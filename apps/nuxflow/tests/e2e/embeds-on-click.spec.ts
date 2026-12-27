import { test, expect, request as playwrightRequest, type Page } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

/**
 * Videos and widgets from other websites load only once the visitor presses them, and the
 * page says so first (UK PECR). The other websites are stubbed: no real request leaves.
 */

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:8787'
const stamp = Date.now()
const post = `e2e-embeds-post-${stamp}`
const canvas = `e2e-embeds-canvas-${stamp}`
const YOUTUBE = 'https://youtu.be/dQw4w9WgXcQ'

test.beforeAll(async () => {
  const admin = await playwrightRequest.newContext({ baseURL: BASE_URL, storageState: ADMIN_STORAGE_STATE_PATH })
  const create = async (data: Record<string, unknown>) => {
    const res = await admin.post('/api/v1/content', { data: { status: 'published', typeSlug: 'page', ...data } })
    expect(res.ok(), await res.text()).toBe(true)
  }
  await create({
    title: 'Embeds in a post', slug: post,
    content: { type: 'doc', content: [
      { type: 'video', attrs: { url: YOUTUBE, caption: 'Our film', aspectRatio: '16:9' } },
      { type: 'embed', attrs: { url: 'https://widget.example.com/player', title: 'Playlist', height: 200 } },
    ] },
  })
  // No clickToLoad: a block saved before that setting existed.
  await create({
    title: 'Embeds on a canvas page', slug: canvas,
    content: { type: 'canvas', blocks: [{ id: 'vid', type: 'canvas-video', props: { url: YOUTUBE } }] },
  })
  await admin.dispose()
})

/** Stubs every other website, and returns the hosts asked for. */
async function outsideHosts(page: Page): Promise<string[]> {
  const hosts: string[] = []
  const own = new URL(BASE_URL).host
  await page.route(url => url.host !== own && url.protocol.startsWith('http'), (route) => {
    hosts.push(new URL(route.request().url()).host)
    return route.fulfill({ contentType: 'text/html', body: '<p>stub player</p>' })
  })
  return hosts
}

test('a post loads its video and embed only when pressed', async ({ page }) => {
  const hosts = await outsideHosts(page)
  await gotoHydrated(page, `/${post}`)
  await page.waitForLoadState('networkidle')
  await expect(page.getByText('Loads YouTube, which may store cookies on your device.')).toBeVisible()
  await expect(page.getByText('Loads widget.example.com, which may store cookies on your device.')).toBeVisible()
  expect(hosts).toEqual([])

  await page.getByRole('link', { name: 'Play video' }).click()
  await expect(page.frameLocator('iframe[title="Our film"]').getByText('stub player')).toBeVisible()
  expect(hosts).toEqual(['www.youtube-nocookie.com'])

  await page.getByRole('link', { name: 'Show content' }).click()
  const embed = page.locator('iframe[title="Playlist"]')
  await expect(embed).toHaveAttribute('sandbox', /allow-scripts/)
  const box = await embed.boundingBox()
  expect(box!.height).toBe(200)
  expect(page.url()).toContain(post)
})

test('an older Video block waits for a press too', async ({ page }) => {
  const hosts = await outsideHosts(page)
  await gotoHydrated(page, `/${canvas}`)
  await page.waitForLoadState('networkidle')
  await expect(page.getByText('Loads YouTube, which may store cookies on your device.')).toBeVisible()
  expect(hosts).toEqual([])
  await page.getByRole('button', { name: 'Play video' }).click()
  await expect(page.frameLocator('iframe[src*="youtube-nocookie.com"]').getByText('stub player')).toBeVisible()
})
