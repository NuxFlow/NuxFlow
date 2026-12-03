import { describe, expect, it, vi } from 'vitest'
import { signLink, verifyLink } from '../../server/utils/signed-links'
import { hmacSha256Hex } from '../../server/utils/webhook-crypto'

const SECRET = 'test-secret-exactly-32-chars-ok!'
// nitropack/runtime is aliased to a stub that reads this global (vitest.config.ts).
vi.stubGlobal('useRuntimeConfig', () => ({ betterAuthSecret: SECRET }))

describe('signed links', () => {
  it('signs exactly `parts.join(":")`, so links sent before this helper existed still verify', async () => {
    expect(await signLink('event-rsvp', 'confirm', 'site1', 'row1'))
      .toBe(await hmacSha256Hex(SECRET, 'event-rsvp:confirm:site1:row1'))
    expect(await signLink('booking-access', 'site1', 'a@b.co', 1767225600000))
      .toBe(await hmacSha256Hex(SECRET, 'booking-access:site1:a@b.co:1767225600000'))
  })

  it('verifies its own tokens and nothing else', async () => {
    const token = await signLink('shop-order', 'site1', 'order1')
    expect(await verifyLink(token, 'shop-order', 'site1', 'order1')).toBe(true)
    // Purpose-bound and row-bound.
    expect(await verifyLink(token, 'shop-download', 'site1', 'order1')).toBe(false)
    expect(await verifyLink(token, 'shop-order', 'site2', 'order1')).toBe(false)
    // Malformed tokens are refused before any comparison.
    expect(await verifyLink(token.toUpperCase(), 'shop-order', 'site1', 'order1')).toBe(false)
    expect(await verifyLink(undefined, 'shop-order', 'site1', 'order1')).toBe(false)
    expect(await verifyLink(`${token}0`, 'shop-order', 'site1', 'order1')).toBe(false)
  })
})
