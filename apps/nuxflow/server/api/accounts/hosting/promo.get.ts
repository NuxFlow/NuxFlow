import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { hostingContext } from '../../../utils/hosting-billing'
import { hostingBillingOptions } from '../../../utils/hosting-platform'
import { getStripeProvider } from '../../../utils/payments/resolve'
import { rateLimit } from '../../../utils/rate-limit'
import { badRequest } from '../../../utils/response'

const querySchema = z.object({
  code: z.string().trim().min(1).max(64),
})

/** Validates a Stripe Promotion Code for the hosting sign-up / restart flow. */
export default defineEventHandler(async (event) => {
  const ctx = await hostingContext(event)
  await rateLimit(event, { limit: 30, windowMs: 60 * 60_000, keyPrefix: 'hosting-promo' })
  const billing = await hostingBillingOptions(ctx.db)
  if (!billing.allowPromoCodes) throw badRequest('Promotion codes are not enabled.')
  const { code } = parseQuery(event, querySchema)
  const stripe = await getStripeProvider(ctx.primaryEvent)
  const promo = await stripe.resolvePromotionCode(code)
  if (!promo) throw notFound('That promotion code is invalid or expired.')
  return promo
})
