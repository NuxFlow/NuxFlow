/**
 * Settings → Payments → "Bookings and class passes": how the card checkout for a paid class
 * place or a class pass works. One JSON setting, saved on its own (never by the shared
 * Settings save, so its defaults are never written by accident). Import-free.
 */

export const BOOKING_CHECKOUT_KEY = 'bookings.checkout'

export interface BookingCheckoutSettings {
  /** Customers can type a discount code made in Stripe's dashboard on Stripe's page. */
  discountCodes: boolean
  /** Stripe Tax works out tax from the customer's billing address. */
  stripeTax: boolean
  /** With Stripe Tax: the prices already include tax. */
  pricesIncludeTax: boolean
}

export const DEFAULT_BOOKING_CHECKOUT: BookingCheckoutSettings = {
  discountCodes: false,
  stripeTax: false,
  pricesIncludeTax: true,
}

/** Lenient: anything unreadable falls back to the default, field by field. */
export function parseBookingCheckout(value: unknown): BookingCheckoutSettings {
  let raw = value
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    }
    catch {
      raw = null
    }
  }
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d)
  return {
    discountCodes: bool(o.discountCodes, DEFAULT_BOOKING_CHECKOUT.discountCodes),
    stripeTax: bool(o.stripeTax, DEFAULT_BOOKING_CHECKOUT.stripeTax),
    pricesIncludeTax: bool(o.pricesIncludeTax, DEFAULT_BOOKING_CHECKOUT.pricesIncludeTax),
  }
}
