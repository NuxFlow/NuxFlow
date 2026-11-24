import { createHmac } from 'node:crypto'
import { test, expect, type Browser, type Page } from '@playwright/test'
import { ADMIN_EMAIL, ADMIN_PASSWORD } from './global-setup'
import { gotoHydrated } from './helpers'

/**
 * Two-step sign-in end to end: turn it on from the account page (scan → code → backup
 * codes), sign in again needing a backup code, see a wrong code refused, then turn it off.
 * Signs in through the form in its own browser contexts, never touching the shared admin
 * session other specs use, and always turns 2FA off again at the end.
 */

// RFC 6238 TOTP (SHA-1, 6 digits, 30 s) — what an authenticator app computes.
function base32Decode(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const ch of input.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0')
  const bytes = bits.match(/.{8}/g) ?? []
  return Buffer.from(bytes.map(b => Number.parseInt(b, 2)))
}
function totp(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)))
  const hmac = createHmac('sha1', base32Decode(secret)).update(counter).digest()
  const offset = hmac[hmac.length - 1]! & 0x0F
  const code = (hmac.readUInt32BE(offset) & 0x7FFFFFFF) % 1_000_000
  return String(code).padStart(6, '0')
}

async function signInWithPassword(browser: Browser): Promise<Page> {
  const context = await browser.newContext()
  const page = await context.newPage()
  await gotoHydrated(page, '/login')
  await page.fill('input[type="email"]', ADMIN_EMAIL)
  await page.fill('input[type="password"]', ADMIN_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  return page
}

async function twoFactorCard(page: Page) {
  await gotoHydrated(page, '/account')
  const card = page.getByTestId('two-factor-card')
  await expect(card).toBeVisible({ timeout: 15_000 })
  return card
}

test.describe.serial('Two-step sign-in', () => {
  let backupCode = ''
  let ownerPage: Page | null = null

  test.afterAll(async ({ browser }) => {
    // Never leave the shared admin account with 2FA on.
    const page = ownerPage ?? await signInWithPassword(browser)
    const card = await twoFactorCard(page)
    const on = card.getByRole('button', { name: 'Turn on' })
    const off = card.getByRole('button', { name: 'Turn off' })
    // The card shows its buttons only once it has read the account's state: wait for one,
    // or a check made too early finds neither and silently leaves 2FA on.
    await expect(on.or(off)).toBeVisible({ timeout: 15_000 })
    if (await off.isVisible()) {
      await off.click()
      await card.getByLabel('Your password').fill(ADMIN_PASSWORD)
      await card.getByRole('button', { name: 'Continue' }).click()
      await expect(page.getByText('Two-step sign-in turned off').first()).toBeVisible({ timeout: 10_000 })
    }
    await expect(on).toBeVisible({ timeout: 10_000 })
    await page.context().close()
  })

  test('turns it on from the account page', async ({ browser }) => {
    const page = await signInWithPassword(browser)
    await page.waitForURL(/\/admin/, { timeout: 20_000 })
    ownerPage = page

    const card = await twoFactorCard(page)
    await card.getByRole('button', { name: 'Turn on' }).click()
    await card.getByLabel('Your password').fill(ADMIN_PASSWORD)
    await card.getByRole('button', { name: 'Continue' }).click()

    const key = (await card.locator('code').first().textContent({ timeout: 10_000 }))!.trim()
    expect(key.length).toBeGreaterThan(10)
    await card.getByLabel('Code from the app').fill(totp(key))
    await card.getByRole('button', { name: 'Turn on' }).click()

    await expect(card.getByText('Save these backup codes now')).toBeVisible({ timeout: 10_000 })
    backupCode = (await card.locator('ul li').first().textContent())!.trim()
    expect(backupCode).not.toBe('')
    await card.getByRole('button', { name: 'I\'ve saved them' }).click()
    await expect(card.getByText('On', { exact: true })).toBeVisible()
  })

  test('signing in now asks for a code; a wrong one is refused, a backup code works', async ({ browser }) => {
    const page = await signInWithPassword(browser)
    await expect(page.getByText('Enter the 6-digit code from your authenticator app.')).toBeVisible({ timeout: 15_000 })
    await expect(page).toHaveURL(/\/login/)

    await page.getByLabel('Code').fill('000000')
    await page.getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByText(/invalid|didn't work/i).first()).toBeVisible({ timeout: 10_000 })
    await expect(page).toHaveURL(/\/login/)

    await page.getByRole('button', { name: /Use a backup code/ }).click()
    await page.getByLabel('Backup code').fill(backupCode)
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.waitForURL(/\/admin/, { timeout: 20_000 })
    await page.context().close()
  })
})
