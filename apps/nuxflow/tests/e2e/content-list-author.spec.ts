/**
 * Content list: the Author filter ("Mine") and the bulk Send for review / Archive actions
 * (content-editor audit F14).
 */
import { test, expect } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

const ids: string[] = []

test.afterEach(async ({ request }) => {
  for (const id of ids.splice(0)) await request.delete(`/api/v1/content/${id}`, { params: { permanent: '1' } })
})

test('"Mine" lists my posts, and selected ones can be sent for review or archived', async ({ page }) => {
  const run = Date.now()
  for (const n of [1, 2]) {
    const res = await page.request.post('/api/v1/content', {
      data: { title: `Mine ${run} ${n}`, slug: `mine-${run}-${n}`, typeSlug: 'post', status: 'draft', content: { type: 'doc', content: [] } },
    })
    expect(res.ok()).toBeTruthy()
    ids.push((await res.json()).id as string)
  }
  const status = (id: string) => async () => (await (await page.request.get(`/api/v1/content/${id}`)).json()).status

  await gotoHydrated(page, `/admin/content?type=post`)
  await page.getByRole('combobox', { name: 'Author' }).click()
  await page.getByRole('option', { name: 'Mine' }).click()
  await page.getByLabel('Find by title or address').fill(`Mine ${run}`)
  await expect(page.getByText(`Mine ${run} 1`)).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText(`Mine ${run} 2`)).toBeVisible()
  // Wait for the search to settle: a reload clears anything selected.
  await expect(page.getByText(/^2 .+ found$/)).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(500)

  await page.getByRole('checkbox', { name: `Select Mine ${run} 1` }).click()
  await page.getByRole('button', { name: 'Send for review' }).click()
  await expect.poll(status(ids[0]!), { timeout: 15_000 }).toBe('review')
  // The list reloads and clears the selection when it's done.
  await expect(page.getByText('1 selected')).toHaveCount(0, { timeout: 15_000 })

  await page.getByRole('checkbox', { name: `Select Mine ${run} 2` }).click()
  await page.getByRole('button', { name: 'Archive', exact: true }).click()
  await expect.poll(status(ids[1]!), { timeout: 15_000 }).toBe('archived')
})
