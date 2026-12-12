/**
 * A backup .zip restores through the Restore tab (QA BUG-054): the file goes up as the raw
 * request body and is read back a piece at a time, not parsed as one big form.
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

test('a downloaded backup .zip restores a deleted page', async ({ page }) => {
  const stamp = Date.now()
  const title = `Restore me ${stamp}`
  const slug = `restore-me-${stamp}`
  const created = await page.request.post('/api/v1/content', {
    data: { title, slug, typeSlug: 'page', status: 'published', content: { type: 'doc', content: [] } },
  })
  expect(created.ok()).toBeTruthy()
  const firstId = (await created.json()).id as string

  const backup = await page.request.get('/api/v1/backup')
  expect(backup.ok()).toBeTruthy()
  const zip = await backup.body()
  expect(zip.subarray(0, 2).toString()).toBe('PK')

  expect((await page.request.delete(`/api/v1/content/${firstId}`, { params: { permanent: '1' } })).ok()).toBeTruthy()

  await gotoHydrated(page, '/admin/import')
  await page.getByRole('button', { name: 'Restore', exact: true }).first().click()
  await page.locator('input[type="file"][accept=".zip,.json"]').setInputFiles({ name: 'backup.zip', mimeType: 'application/zip', buffer: zip })
  const restore = page.getByRole('button', { name: 'Restore', exact: true }).last()
  await expect(restore).toBeEnabled()
  const posted = page.waitForRequest(r => r.url().includes('/api/v1/restore') && r.method() === 'POST')
  await restore.click()
  await page.getByRole('button', { name: 'Restore backup' }).click()
  expect((await posted).headers()['content-type']).toBe('application/octet-stream')
  await expect(page.getByText('Restore complete')).toBeVisible({ timeout: 60_000 })

  const list = await page.request.get('/api/v1/content', { params: { q: title, type: 'page' } })
  const items = ((await list.json()).items ?? []) as Array<{ id: string; title: string }>
  const restored = items.find(i => i.title === title)
  expect(restored).toBeTruthy()
  contentId = restored!.id
})
