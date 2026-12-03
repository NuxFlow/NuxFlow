/**
 * E2E checks for the admin and public pages added late Nov / early Dec 2026 that no spec
 * opened yet: My account inside the admin, Features, Webhooks, Bookings, Today's bookings,
 * the packing slip, Super Admin → Customers and the public author archive.
 *
 * Their server routes are covered by integration tests; these make sure each page renders,
 * reads its data and that its main controls work in a real browser.
 */
import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

const RUN = Date.now().toString(36)
const DAY = 86_400_000
const isoDay = (date: Date) => date.toISOString().slice(0, 10)

async function createContent(request: APIRequestContext, data: Record<string, unknown>) {
  const res = await request.post('/api/v1/content', { data: { status: 'published', content: { type: 'doc', content: [] }, ...data } })
  expect(res.ok(), await res.text()).toBe(true)
  return (await res.json()) as { id: string }
}

const sidebar = (page: Page) => page.locator('aside, nav').filter({ has: page.getByRole('link', { name: 'Dashboard' }) }).first()

test.describe('My account in the admin', () => {
  test('shows the account page inside the admin layout', async ({ page }) => {
    await gotoHydrated(page, '/admin/account')
    await expect(page.getByRole('heading', { name: 'My account' })).toBeVisible()
    await expect(page.getByText('Manage your profile and membership')).toBeVisible()
    await expect(sidebar(page).getByRole('link', { name: 'Dashboard' })).toBeVisible()
  })
})

test.describe.serial('Features', () => {
  test.afterAll(async ({ request }) => {
    // Every module on is the default; leave it that way for the other specs.
    const settings = await (await request.get('/api/v1/settings')).json()
    const current = (settings.settings?.['admin.features'] ?? {}) as Record<string, boolean>
    await request.patch('/api/v1/settings', { data: { settings: { 'admin.features': Object.fromEntries(Object.keys(current).map(k => [k, true])) } } })
  })

  test('switching a module off hides its menu link, and on brings it back', async ({ page }) => {
    // Mailing list sits in the sidebar's Audience group, which may be folded away.
    const mailingLink = () => sidebar(page).getByRole('link', { name: 'Mailing list' })
    async function openAudience() {
      const group = sidebar(page).getByRole('button', { name: 'Audience' })
      if (await group.getAttribute('aria-expanded') === 'false') await group.click()
    }

    await gotoHydrated(page, '/admin/features')
    await expect(page.getByRole('heading', { name: 'Features' })).toBeVisible()
    await expect(page.getByText(/\d+ of \d+ active/)).toBeVisible()
    await openAudience()
    await expect(mailingLink()).toBeVisible()

    const toggle = page.getByRole('switch', { name: 'Toggle Mailing List' })
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await toggle.click()
    await expect(page.getByText('Mailing List hidden', { exact: true })).toBeVisible()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await gotoHydrated(page, '/admin/features')
    await openAudience()
    await expect(mailingLink()).toHaveCount(0)

    await page.getByRole('switch', { name: 'Toggle Mailing List' }).click()
    await expect(page.getByText('Mailing List shown', { exact: true })).toBeVisible()
    await gotoHydrated(page, '/admin/features')
    await openAudience()
    await expect(mailingLink()).toBeVisible()
  })
})

test.describe.serial('Outgoing webhooks', () => {
  const NAME = `E2E Hook ${RUN}`

  test.afterAll(async ({ request }) => {
    const list = await (await request.get('/api/v1/webhooks')).json() as { webhooks?: Array<{ id: string; name: string }> }
    for (const w of list.webhooks ?? []) {
      if (w.name === NAME) await request.delete(`/api/v1/webhooks/${w.id}`)
    }
  })

  test('create shows the signing secret once, then pause and delete', async ({ page }) => {
    await gotoHydrated(page, '/admin/settings/webhooks')
    await expect(page.getByRole('heading', { name: 'Webhooks' })).toBeVisible()

    await page.getByRole('button', { name: 'New webhook' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('New outgoing webhook')).toBeVisible()
    const create = dialog.getByRole('button', { name: 'Create webhook' })
    await expect(create).toBeDisabled()
    await dialog.getByRole('textbox').nth(0).fill(NAME)
    await dialog.getByRole('textbox').nth(1).fill('https://example.com/e2e-hook')
    await expect(create).toBeEnabled()
    await create.click()

    await expect(page.getByText(`Signing secret for ${NAME} — copy it now`)).toBeVisible()

    const toggle = page.getByRole('switch', { name: `Toggle ${NAME}` })
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await toggle.click()
    await expect(page.getByText('Webhook paused', { exact: true })).toBeVisible()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')

    await page.getByRole('button', { name: `Delete ${NAME}` }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
    await expect(page.getByText('Webhook deleted', { exact: true })).toBeVisible()
    await expect(page.getByRole('switch', { name: `Toggle ${NAME}` })).toHaveCount(0)
  })
})

test.describe.serial('Bookings and today\'s list', () => {
  const TITLE = `E2E Workshop ${RUN}`
  // A few days ahead, at midday UTC, so it's the same day in any site time zone and no
  // other spec's event shares the day.
  const day = isoDay(new Date(Date.now() + 5 * DAY))
  let eventId = ''

  test.beforeAll(async ({ request }) => {
    const created = await createContent(request, {
      typeSlug: 'event',
      title: TITLE,
      slug: `e2e-workshop-${RUN}`,
      eventStartAt: `${day}T12:00:00.000Z`,
      eventEndAt: `${day}T13:00:00.000Z`,
      eventRsvpEnabled: true,
      eventRsvpCapacity: 10,
    })
    eventId = created.id
    const add = await request.post('/api/v1/rsvps', { data: { action: 'add', event: eventId, name: 'Ada Arrival', email: `ada-${RUN}@example.test`, seats: 2 } })
    expect(add.ok(), await add.text()).toBe(true)
  })

  test.afterAll(async ({ request }) => {
    if (eventId) await request.delete(`/api/v1/content/${eventId}`)
  })

  test('Bookings lists the upcoming event with its places taken', async ({ page }) => {
    await gotoHydrated(page, '/admin/events')
    await expect(page.getByRole('heading', { name: 'Bookings' })).toBeVisible()
    const row = page.getByRole('link', { name: new RegExp(TITLE) })
    await expect(row).toBeVisible({ timeout: 15_000 })
    await expect(row).toContainText(/[12] of 10/)
    await row.click()
    await expect(page).toHaveURL(new RegExp(`/admin/events/${eventId}`))
  })

  test('Today\'s bookings lists that day\'s people and ticks them off', async ({ page }) => {
    await gotoHydrated(page, `/admin/bookings/today?date=${day}`)
    await expect(page.getByRole('heading', { name: 'Today\'s bookings' })).toBeVisible()
    const entry = page.getByTestId('day-list-entry').filter({ hasText: TITLE })
    await expect(entry).toBeVisible({ timeout: 15_000 })
    await expect(entry).toContainText('2 booked')
    await expect(page.getByTestId('day-list-totals')).toHaveText(/0 of \d+ arrived/)

    const tick = entry.getByRole('checkbox', { name: 'Ada Arrival has arrived' })
    await tick.click()
    await expect(tick).toHaveAttribute('aria-checked', 'true')
    await page.reload()
    await expect(page.getByTestId('day-list-entry').filter({ hasText: TITLE }).getByRole('checkbox', { name: 'Ada Arrival has arrived' }))
      .toHaveAttribute('aria-checked', 'true', { timeout: 15_000 })

    await page.getByTestId('day-list-search').fill('nobody-matches-this')
    await expect(page.getByText('Nobody on this day matches that.')).toBeVisible()
  })

  test('a day with nothing on says so, and the arrows move between days', async ({ page }) => {
    const empty = isoDay(new Date(Date.now() + 400 * DAY))
    await gotoHydrated(page, `/admin/bookings/today?date=${empty}`)
    await expect(page.getByText('Nothing booked on this day.')).toBeVisible({ timeout: 15_000 })
    await page.getByRole('button', { name: 'Next day' }).click()
    await expect(page).toHaveURL(new RegExp(`date=${isoDay(new Date(new Date(`${empty}T00:00:00Z`).getTime() + DAY))}`))
  })
})

test.describe('Packing slip', () => {
  test('says when no order is chosen, and shows the error for an unknown order', async ({ page }) => {
    await gotoHydrated(page, '/admin/orders/slip')
    await expect(page.getByText('No order chosen.')).toBeVisible()

    await gotoHydrated(page, '/admin/orders/slip?id=01JNOTANORDER0000000000000')
    await expect(page.getByText('No order chosen.')).toHaveCount(0)
    await expect(page.getByText(/not found|could not load/i)).toBeVisible({ timeout: 15_000 })
  })
})

test.describe('Super Admin → Customers', () => {
  test.afterAll(async ({ request }) => {
    await request.put('/api/v1/admin/platform', { data: { hostingEnabled: false } })
  })

  test('is out of reach while hosting is off, and lists customers once it is on', async ({ page, request }) => {
    await request.put('/api/v1/admin/platform', { data: { hostingEnabled: false } })
    expect((await request.get('/api/v1/admin/customers')).status()).toBe(404)

    await request.put('/api/v1/admin/platform', { data: { hostingEnabled: true } })
    await gotoHydrated(page, '/admin/super/customers')
    await expect(page.getByRole('heading', { name: 'Customers' })).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Find customers' })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('combobox', { name: 'Subscription filter' })).toContainText(/All \(\d+\)/)
  })
})

test.describe('Public author archive', () => {
  test('lists the author\'s published posts, and an unknown author is a 404', async ({ page, request }) => {
    const session = await (await request.get('/api/v1/auth/session')).json() as { user: { id: string; name: string } }
    const title = `E2E Author Post ${RUN}`
    const post = await createContent(request, { typeSlug: 'post', title, slug: `e2e-author-post-${RUN}` })

    try {
      await gotoHydrated(page, `/author/${session.user.id}`)
      await expect(page.getByRole('heading', { level: 1, name: session.user.name })).toBeVisible()
      await expect(page.getByText(/\d+ posts?/)).toBeVisible()
      await expect(page.getByRole('link', { name: title })).toBeVisible()

      const res = await page.goto('/author/01JNOSUCHAUTHOR00000000000')
      expect(res?.status()).toBe(404)
    }
    finally {
      await request.delete(`/api/v1/content/${post.id}`)
    }
  })
})
