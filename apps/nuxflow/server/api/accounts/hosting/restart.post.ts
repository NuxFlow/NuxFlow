import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { hostingContext, restartHostingSubscription } from '../../../utils/hosting-billing'
import { rateLimit } from '../../../utils/rate-limit'

const bodySchema = z.object({
  id: z.string().min(1).max(64),
})

/** Restarts a cancelled/paused hosting subscription via a fresh Stripe Checkout session. */
export default defineEventHandler(async (event) => {
  const ctx = await hostingContext(event)
  const session = await requireSession(event)
  await rateLimit(event, { limit: 10, windowMs: 60 * 60_000, keyPrefix: 'hosting-restart' })
  const { id } = await parseBody(event, bodySchema)
  return restartHostingSubscription(ctx, {
    subscriptionId: id,
    user: { id: session.user.id, email: session.user.email, name: session.user.name },
  })
})
