/**
 * "Someone else is editing this" (content-editor audit F4). The e2e setup has one login, so
 * this checks the editor's heartbeat runs and that your own second tab isn't "someone
 * else"; two people are covered by tests/integration/content-presence.test.ts.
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

test('the editor says it has a page open, and your own second tab is not someone else', async ({ page, context }) => {
  const res = await page.request.post('/api/v1/content', {
    data: { title: 'Presence test', slug: `presence-${Date.now()}`, status: 'draft', content: { type: 'doc', content: [] } },
  })
  expect(res.ok()).toBeTruthy()
  contentId = (await res.json()).id as string

  const beat = page.waitForResponse(r => r.url().endsWith('/_nuxflow/editing') && r.request().method() === 'POST')
  await gotoHydrated(page, `/admin/content/${contentId}`)
  const answer = await (await beat).json() as { others: unknown[] }
  expect(answer.others).toEqual([])

  const second = await context.newPage()
  const secondBeat = second.waitForResponse(r => r.url().endsWith('/_nuxflow/editing'))
  await gotoHydrated(second, `/admin/content/${contentId}`)
  expect(((await (await secondBeat).json()) as { others: unknown[] }).others).toEqual([])
  await expect(second.getByTestId('editing-others')).toHaveCount(0)
  await second.close()
})
