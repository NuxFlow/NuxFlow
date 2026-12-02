import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { hostingContext, restartHostingSubscription } from '../../../utils/hosting-billing'
import { rateLimit } from '../../../utils/rate-limit'

const bodySchema = z.object({
  id: z.string().min(1).max(64),
  planId: z.string().min(1).max(64).optional(),
  interval: z.enum(['month', 'year']).optional(),
  promoCode: z.string().trim().max(64).optional(),
})

/** Restarts a cancelled/ended hosting subscription via a fresh Stripe Checkout session. */
export default defineEventHandler(async (event) => {
  const ctx = await hostingContext(event)
  const session = await requireSession(event)
  await rateLimit(event, { limit: 10, windowMs: 60 * 60_000, keyPrefix: 'hosting-restart' })
  const body = await parseBody(event, bodySchema)
  return restartHostingSubscription(ctx, {
    subscriptionId: body.id,
    planId: body.planId,
    interval: body.interval,
    promoCode: body.promoCode,
    user: { id: session.user.id, email: session.user.email, name: session.user.name },
  })
})
