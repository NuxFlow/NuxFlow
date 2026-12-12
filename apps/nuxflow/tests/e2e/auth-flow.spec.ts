import { test, expect } from '@playwright/test'
import { ADMIN_EMAIL, ADMIN_PASSWORD } from './global-setup'
import { gotoHydrated } from './helpers'

/**
 * Auth flow E2E tests:
 * - Admin login → redirected to dashboard
 * - Logout
 * - Invalid credentials show error
 * - Forgot-password page UI
 * - Reset-password page UI (no token)
 */

test.describe('Login flow', () => {
  test('shows the login form', async ({ page }) => {
    await page.goto('/login')
    await page.waitForSelector('input[type="email"]')
    await expect(page.locator('input[type="email"]')).toBeVisible()
    await expect(page.locator('input[type="password"]')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  })

  test('shows a link to register', async ({ page }) => {
    await page.goto('/login')
    await page.waitForSelector('a[href="/register"]')
    await expect(page.locator('a[href="/register"]')).toBeVisible()
  })

  test('successful admin login redirects to dashboard', async ({ page }) => {
    await page.goto('/login')
    await page.waitForSelector('input[type="email"]')

    await page.fill('input[type="email"]', ADMIN_EMAIL)
    await page.fill('input[type="password"]', ADMIN_PASSWORD)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()

    // After login, admin should land in the admin dashboard
    await page.waitForURL(/\/admin/, { timeout: 20_000 })
    expect(page.url()).toContain('/admin')
  })

  // Signing out leaves /admin for a public page, which must be a full page load: the
  // public theme and dark-mode script are only added when the server renders the HTML,
  // so a client-side route change showed the page unstyled until a refresh.
  test('signing out loads the next page fresh from the server', async ({ page }) => {
    await page.goto('/login')
    await page.waitForSelector('input[type="email"]')
    await page.fill('input[type="email"]', ADMIN_EMAIL)
    await page.fill('input[type="password"]', ADMIN_PASSWORD)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.waitForURL(/\/admin/, { timeout: 20_000 })

    await page.evaluate(() => { (window as unknown as { __beforeSignOut?: boolean }).__beforeSignOut = true })
    await page.getByRole('button', { name: 'Sign out' }).first().click()
    await page.waitForURL(url => !url.pathname.startsWith('/admin'), { timeout: 20_000 })
    await page.waitForLoadState('load')

    expect(await page.evaluate(() => (window as unknown as { __beforeSignOut?: boolean }).__beforeSignOut)).toBeUndefined()
  })

  test('invalid credentials show an error message', async ({ page }) => {
    await page.goto('/login')
    await page.waitForSelector('input[type="email"]')

    await page.fill('input[type="email"]', 'wrong@example.com')
    await page.fill('input[type="password"]', 'wrongpassword')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()

    // An error alert or message should appear
    await page.waitForSelector('[role="alert"], .error, [data-test="error"]', { timeout: 10_000 })
      .catch(async () => {
        // Alternatively look for text containing 'Invalid' or 'incorrect'
        await expect(page.locator('body')).toContainText(/invalid|incorrect|failed/i)
      })
  })
})

// A "confirm your email" link only works signed in as the account it's for
// (server/utils/verify-email-gate.ts). The token here is unsigned, so once signed in
// Better Auth itself refuses it — which shows the link was carried through sign-in.
function confirmLink(email: string) {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const token = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ email })}.not-signed`
  return `/api/auth/verify-email?${new URLSearchParams({ token, callbackURL: '/account' })}`
}

test.describe('Confirm-email links', () => {
  test('ask a signed-out visitor to sign in, then carry on to the link', async ({ page }) => {
    await page.goto(confirmLink(ADMIN_EMAIL.toLowerCase()))
    await page.waitForURL(/\/login\?/)
    await expect(page.getByText('Sign in to confirm your email address')).toBeVisible()

    await page.fill('input[type="email"]', ADMIN_EMAIL)
    await page.fill('input[type="password"]', ADMIN_PASSWORD)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.waitForURL(/\/account\?error=INVALID_TOKEN/, { timeout: 20_000 })
  })
})

test.describe('Forgot-password page', () => {
  test('renders the forgot-password form', async ({ page }) => {
    await page.goto('/forgot-password')
    await page.waitForSelector('input[type="email"]')
    await expect(page.locator('input[type="email"]')).toBeVisible()
    await expect(page.getByRole('button', { name: /send reset link/i })).toBeVisible()
  })

  test('shows a success message after submitting any email (prevents enumeration)', async ({ page }) => {
    await page.goto('/forgot-password')
    await page.waitForSelector('input[type="email"]')

    await page.fill('input[type="email"]', 'anyemail@example.com')
    await page.getByRole('button', { name: /send reset link/i }).click()

    // Should always show a "check your inbox" style message regardless of whether the email exists
    await expect(page.locator('body')).toContainText(/check your inbox|reset link|sent/i, { timeout: 10_000 })
  })
})

test.describe('Reset-password page', () => {
  test('shows an incomplete-link message when no token is in the URL', async ({ page }) => {
    await page.goto('/reset-password')
    await page.waitForSelector('body')
    await expect(page.locator('body')).toContainText(/incomplete link/i)
    await expect(page.getByRole('link', { name: /request new link/i })).toBeVisible()
  })

  // Better Auth redirects an expired or used token back with ?error=INVALID_TOKEN and no
  // token — that must read as "expired", not "missing a token".
  test('says an expired reset link has expired and offers a new one', async ({ page }) => {
    await page.goto('/reset-password?error=INVALID_TOKEN')
    await expect(page.locator('body')).toContainText(/this reset link has expired/i)
    await expect(page.getByRole('link', { name: /send me a new link/i })).toHaveAttribute('href', /\/forgot-password/)
  })

  test('says an expired invitation link has expired', async ({ page }) => {
    await page.goto('/reset-password?error=INVALID_TOKEN&purpose=invite')
    await expect(page.locator('body')).toContainText(/this invitation link has expired/i)
    await expect(page.getByRole('link', { name: /send me a new link/i })).toBeVisible()
  })

  test('shows the password form when a token is present in the URL', async ({ page }) => {
    await page.goto('/reset-password?token=fake-token-for-ui-test')
    // The page has both a "New password" and a "Confirm new password" field
    // (both type="password") — name= is the unambiguous one.
    await page.waitForSelector('input[name="password"]')
    await expect(page.locator('input[name="password"]')).toBeVisible()
    await expect(page.locator('input[name="confirmPassword"]')).toBeVisible()
    await expect(page.getByRole('button', { name: /reset password/i })).toBeVisible()
  })

  test('a token the server refuses turns into the expired panel with a new-link button', async ({ page }) => {
    await gotoHydrated(page, '/reset-password?token=fake-token-for-ui-test')
    await page.locator('input[name="password"]').fill('new-password-123')
    await page.locator('input[name="confirmPassword"]').fill('new-password-123')
    await page.getByRole('button', { name: /reset password/i }).click()
    await expect(page.locator('body')).toContainText(/expired or was already used/i)
    await expect(page.getByRole('link', { name: /send me a new link/i })).toBeVisible()
  })
})

test.describe('Register page', () => {
  test('renders the registration form', async ({ page }) => {
    await page.goto('/register')
    await page.waitForSelector('input[type="email"]')
    await expect(page.locator('input[type="email"]')).toBeVisible()
    // Both a "Password" and a "Confirm password" field are type="password".
    await expect(page.locator('input[name="password"]')).toBeVisible()
    await expect(page.getByRole('button', { name: /create account|register|sign up/i })).toBeVisible()
  })
})
