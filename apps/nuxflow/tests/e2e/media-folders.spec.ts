import { test, expect, request as playwrightRequest } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

/**
 * Media library folders: "New folder here" makes a folder inside the one being looked at,
 * and the pencil renames one.
 */

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:8787'
const run = Date.now().toString(36)
const parentName = `Clients ${run}`

test.beforeAll(async () => {
  const admin = await playwrightRequest.newContext({ baseURL: BASE_URL, storageState: ADMIN_STORAGE_STATE_PATH })
  const created = await admin.post('/api/v1/media/folders', { data: { name: parentName } })
  expect(created.ok(), await created.text()).toBe(true)
  await admin.dispose()
})

test('makes a folder inside another, and renames it', async ({ page }) => {
  await gotoHydrated(page, '/admin/media')
  await page.getByText(parentName, { exact: true }).click()

  await page.getByRole('button', { name: 'New folder here' }).click()
  await page.getByPlaceholder('Folder name').fill(`Smith ${run}`)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByText(`Smith ${run}`, { exact: true })).toBeVisible()

  const list = await (await page.request.get('/api/v1/media/folders')).json() as { folders: Array<{ id: string; name: string; parentId: string | null }> }
  const parent = list.folders.find(f => f.name === parentName)!
  const child = list.folders.find(f => f.name === `Smith ${run}`)!
  expect(child.parentId).toBe(parent.id)

  await page.getByRole('button', { name: `Rename or move folder Smith ${run}` }).click({ force: true })
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox').fill(`Smith wedding ${run}`)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText(`Smith wedding ${run}`, { exact: true })).toBeVisible()
})
