/**
 * E2E tests for authenticated admin flows.
 *
 * Covers: dashboard navigation, content list, content editor entry point,
 * settings pages, media library, and SEO settings.
 *
 * All tests here share ONE admin session (see ADMIN_STORAGE_STATE_PATH in
 * global-setup.ts) rather than logging in fresh per test — logging in through
 * the UI 14 times in a row tripped the real 10-per-10-minutes rate limit on
 * /api/auth/sign-in/email the first time this suite ran in CI. Playwright
 * still runs these sequentially (workers: 1 in playwright.config.ts) and each
 * test gets its own isolated page/context, so there's no cross-test state
 * beyond the shared login.
 */
import { test, expect } from '@playwright/test'
import { ADMIN_STORAGE_STATE_PATH } from './global-setup'
import { gotoHydrated } from './helpers'

test.use({ storageState: ADMIN_STORAGE_STATE_PATH })

// ---------------------------------------------------------------------------
// Admin shell
// ---------------------------------------------------------------------------

test.describe('Admin dashboard', () => {
  test('renders the admin area after login', async ({ page }) => {
    await page.goto('/admin')
    expect(page.url()).toContain('/admin')
    // Sidebar navigation should be present
    await expect(page.locator('nav, aside, [role="navigation"]').first()).toBeVisible({ timeout: 10_000 })
  })

  test('sidebar contains a link to Content', async ({ page }) => {
    await page.goto('/admin')
    const contentLink = page.getByRole('link', { name: /content/i }).first()
    await expect(contentLink).toBeVisible({ timeout: 10_000 })
  })

  test('sidebar contains a link to Media', async ({ page }) => {
    await page.goto('/admin')
    const mediaLink = page.getByRole('link', { name: /media/i }).first()
    await expect(mediaLink).toBeVisible({ timeout: 10_000 })
  })
})

// ---------------------------------------------------------------------------
// Content management
// ---------------------------------------------------------------------------

test.describe('Admin content list', () => {
  test('navigates to /admin/content without error', async ({ page }) => {
    await page.goto('/admin/content')
    await expect(page).toHaveURL(/\/admin\/content/, { timeout: 15_000 })
    await expect(page.locator('body')).not.toContainText('404')
    await expect(page.locator('body')).not.toContainText('500')
  })

  test('All content lists every type, with a Type column, and narrows to one type', async ({ page }) => {
    await gotoHydrated(page, '/admin/content')
    await expect(page.getByRole('heading', { level: 1, name: 'All content' })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('columnheader', { name: 'Type' })).toBeVisible()
    await expect(page.getByRole('cell', { name: 'Page', exact: true }).first()).toBeVisible()
    await expect(page.getByRole('link', { name: 'New page' })).toBeVisible()
    await gotoHydrated(page, '/admin/content?type=post')
    await expect(page.getByRole('heading', { level: 1, name: 'Posts' })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('columnheader', { name: 'Type' })).toHaveCount(0)
  })

  test('shows a button to create new content', async ({ page }) => {
    await page.goto('/admin/content')
    // Rendered as a UButton :to="..." (a navigation link, role="link"), not a <button>.
    const createBtn = page.getByRole('link', { name: /new|create|add/i }).first()
    await expect(createBtn).toBeVisible({ timeout: 10_000 })
  })

  test('clicking create opens an editor or dialog', async ({ page }) => {
    await page.goto('/admin/content')
    await page.waitForLoadState('networkidle')

    const createBtn = page.getByRole('link', { name: /new|create|add/i }).first()
    await createBtn.click()

    // Allow navigation or modal to settle
    await page.waitForTimeout(1500)

    const isModal = await page.locator('[role="dialog"]').isVisible()
    const isEditorPage = page.url().includes('/admin/content/')
    expect(isModal || isEditorPage).toBe(true)
  })
})

test.describe('Admin content editor', () => {
  test('navigates to /admin/content/:id page structure without error', async ({ page }) => {
    // Go to content list and try to open the first item if one exists
    await page.goto('/admin/content')
    await page.waitForLoadState('networkidle')

    // Look for any row/link that leads to an editor
    const editorLink = page.getByRole('link', { name: /edit|view/i }).first()
    if (await editorLink.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await editorLink.click()
      await page.waitForURL(/\/admin\/content\//, { timeout: 15_000 })
      await expect(page.locator('body')).not.toContainText('404')
    } else {
      // No items yet — verify the list page itself is well-formed
      await expect(page.locator('body')).not.toContainText('Error')
    }
  })
})

// ---------------------------------------------------------------------------
// Media library
// ---------------------------------------------------------------------------

test.describe('Admin media library', () => {
  test('loads /admin/media without error', async ({ page }) => {
    await page.goto('/admin/media')
    await expect(page).toHaveURL(/\/admin\/media/, { timeout: 15_000 })
    await expect(page.locator('body')).not.toContainText('404')
  })

  test('shows an upload button or drop zone', async ({ page }) => {
    await page.goto('/admin/media')
    await page.waitForLoadState('networkidle')

    const uploadBtn = page.getByRole('button', { name: /upload|add|import/i }).first()
    const dropzone = page.locator('[data-testid="dropzone"], .dropzone, [class*="drop"]').first()

    const hasUpload = (await uploadBtn.isVisible({ timeout: 5_000 }).catch(() => false))
      || (await dropzone.isVisible({ timeout: 5_000 }).catch(() => false))
    expect(hasUpload).toBe(true)
  })

  test('loads the /admin/media/videos page without error', async ({ page }) => {
    await page.goto('/admin/media/videos')
    await expect(page).toHaveURL(/\/admin\/media\/videos/, { timeout: 15_000 })
    await expect(page.locator('body')).not.toContainText('404')
  })
})

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

test.describe('Admin settings pages', () => {
  test('loads /admin/settings without error', async ({ page }) => {
    await page.goto('/admin/settings')
    await expect(page).toHaveURL(/\/admin\/settings/, { timeout: 15_000 })
    await expect(page.locator('body')).not.toContainText('404')
  })

  test('loads /admin/seo without error', async ({ page }) => {
    await page.goto('/admin/seo')
    await expect(page).toHaveURL(/\/admin\/seo/, { timeout: 15_000 })
    await expect(page.locator('body')).not.toContainText('404')
  })

  test('SEO page shows the AI & crawlers tab', async ({ page }) => {
    await page.goto('/admin/seo')
    await page.waitForLoadState('networkidle')

    const aiTab = page.getByRole('button', { name: /ai & crawlers/i })
    await expect(aiTab).toBeVisible({ timeout: 10_000 })
    await aiTab.click()
    await expect(page.getByText(/ai crawler access \(geo\)/i)).toBeVisible({ timeout: 10_000 })
  })

  test('the AI tab offers Workers AI, AI Gateway and a test button', async ({ page }) => {
    await gotoHydrated(page, '/admin/settings?tab=AI%20Settings')
    await expect(page.getByText('AI Gateway (optional)')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Test saved settings' })).toBeVisible()
    await page.getByRole('combobox').first().click()
    await expect(page.getByRole('option', { name: /Cloudflare Workers AI/ })).toBeVisible()
  })

  // The shared Save used to send the AI block too, and a site that had never chosen a provider
  // was written as 'openai': saving the site's name quietly stopped its AI working.
  // Save now sends only what changed, so change one field and check nothing else rides along.
  test('saving another settings tab leaves the AI provider alone', async ({ page }) => {
    await page.route('**/api/v1/settings', route => route.request().method() === 'PATCH' ? route.fulfill({ json: {} }) : route.fallback())
    await gotoHydrated(page, '/admin/settings')
    await page.getByPlaceholder('My Site').fill('Renamed in e2e')
    const patch = page.waitForRequest(r => r.url().endsWith('/api/v1/settings') && r.method() === 'PATCH')
    await page.getByRole('button', { name: /save/i }).first().click()
    const body = (await patch).postDataJSON()
    expect(body.ai).toBeUndefined()
    expect(body).toEqual({ name: 'Renamed in e2e' })
  })

  test('the AI tab saves only AI settings', async ({ page }) => {
    await page.route('**/api/v1/settings', route => route.request().method() === 'PATCH' ? route.fulfill({ json: {} }) : route.fallback())
    await gotoHydrated(page, '/admin/settings?tab=AI%20Settings')
    const patch = page.waitForRequest(r => r.url().endsWith('/api/v1/settings') && r.method() === 'PATCH')
    await page.getByRole('button', { name: 'Save AI settings' }).click()
    const body = (await patch).postDataJSON()
    expect(Object.keys(body).sort()).toEqual(['ai', 'cloudflare'])
    expect(Object.keys(body.cloudflare)).toEqual(['accountId'])
    expect(body.ai).toHaveProperty('gatewayId')
  })
})

// ---------------------------------------------------------------------------
// Super admin → Sites
// ---------------------------------------------------------------------------

test.describe('Super admin sites list', () => {
  // The delete button used to sit inside <UTooltip>, which renders nothing without a
  // <UApp> provider — so the button was missing entirely. The e2e admin is the first
  // install's super admin and its only site is the current one, so the button shows
  // but is disabled.
  test('shows a delete button for each site (disabled for the current one)', async ({ page }) => {
    await page.goto('/admin/super/sites')
    const del = page.getByRole('button', { name: /^delete /i }).first()
    await expect(del).toBeVisible({ timeout: 10_000 })
    await expect(del).toBeDisabled()
  })
})

test.describe('Settings side menu', () => {
  test('links to API keys and the audit log', async ({ page }) => {
    await page.goto('/admin/settings')
    await page.locator('#admin-main').getByRole('link', { name: /api keys/i }).click()
    await expect(page).toHaveURL(/\/admin\/settings\/api-keys/)
    await expect(page.getByRole('heading', { name: /api keys/i })).toBeVisible()
    // Ready-to-paste lines for connecting an AI assistant (plan 25, F3).
    const connect = page.getByTestId('mcp-connect')
    await expect(connect).toContainText('/api/v1/mcp')
    await expect(connect).toContainText('claude mcp add --transport http nuxflow')
  })
})
