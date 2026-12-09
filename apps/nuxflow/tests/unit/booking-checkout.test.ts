import { describe, it, expect } from 'vitest'
import { DEFAULT_BOOKING_CHECKOUT, parseBookingCheckout } from '../../shared/lib/booking-checkout'

describe('parseBookingCheckout', () => {
  it('falls back to the defaults for anything unreadable', () => {
    expect(parseBookingCheckout(null)).toEqual(DEFAULT_BOOKING_CHECKOUT)
    expect(parseBookingCheckout('not json')).toEqual(DEFAULT_BOOKING_CHECKOUT)
    expect(parseBookingCheckout([true])).toEqual(DEFAULT_BOOKING_CHECKOUT)
  })

  it('keeps only true/false values, field by field', () => {
    expect(parseBookingCheckout({ discountCodes: true, stripeTax: 'yes', pricesIncludeTax: false, extra: 1 }))
      .toEqual({ discountCodes: true, stripeTax: false, pricesIncludeTax: false })
  })

  it('reads a stored JSON string', () => {
    expect(parseBookingCheckout('{"stripeTax":true}')).toEqual({ ...DEFAULT_BOOKING_CHECKOUT, stripeTax: true })
  })
})
