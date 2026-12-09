import type { H3Event } from 'h3'
import { BOOKING_CHECKOUT_KEY, parseBookingCheckout } from '../../shared/lib/booking-checkout'
import { resolveSetting } from './settings'

/**
 * What Settings → Payments → "Bookings and class passes" asks of a class place or pass
 * checkout, as `createPaymentCheckout()` options. Discount codes are made in Stripe and typed
 * on Stripe's page; the webhook records the code and what came off.
 */
export async function bookingCheckoutOptions(event: H3Event): Promise<{ allowPromotionCodes: boolean, automaticTax: boolean, pricesIncludeTax: boolean }> {
  const s = parseBookingCheckout(await resolveSetting(event, BOOKING_CHECKOUT_KEY))
  return { allowPromotionCodes: s.discountCodes, automaticTax: s.stripeTax, pricesIncludeTax: s.pricesIncludeTax }
}
