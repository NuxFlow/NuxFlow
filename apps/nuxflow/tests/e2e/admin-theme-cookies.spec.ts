/**
 * E2E tests for the admin's colour cookies (useAdminTheme()): they're only for someone who
 * picked a colour in the admin. Every public visitor used to be given both for a year, before
 * any cookie choice, and each then skipped the page cache.
 */
import { test, expect } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

const themeCookies = (cookies: { name: string; value: string }[]) =>
  cookies.filter(c => c.name.startsWith('nuxflow-admin-')).map(c => `${c.name}=${c.value}`)

test('a public visitor gets no cookies from looking at a page', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  // A query string of its own, so the page is rendered rather than served from the cache.
  const response = await page.goto(`/?nocache=${Date.now()}`)
  expect(await response!.headerValue('set-cookie')).toBeNull()
  await gotoHydrated(page, '/')
  expect(await context.cookies()).toEqual([])
  await context.close()
})

test('a chosen admin colour is remembered, and Reset removes it', async ({ browser }) => {
  const context = await browser.newContext({ storageState: ADMIN_STORAGE_STATE_PATH })
  const page = await context.newPage()
  await gotoHydrated(page, '/admin')
  expect(themeCookies(await context.cookies())).toEqual([])

  await page.getByRole('button', { name: 'Admin appearance' }).click()
  await page.getByRole('button', { name: 'Emerald' }).click()
  await expect.poll(async () => themeCookies(await context.cookies())).toEqual(['nuxflow-admin-primary=emerald'])

  await gotoHydrated(page, '/admin')
  await page.getByRole('button', { name: 'Admin appearance' }).click()
  await expect(page.getByRole('button', { name: 'Emerald' })).toHaveClass(/border-primary/)
  await page.getByRole('button', { name: 'Reset' }).click()
  await expect.poll(async () => themeCookies(await context.cookies())).toEqual([])
  await context.close()
})
