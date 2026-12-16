import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { hostingContext, requestEuStorage } from '../../../utils/hosting-billing'
import { rateLimit } from '../../../utils/rate-limit'

const bodySchema = z.object({ id: z.string().min(1).max(64) })

/** My hosting → "Request EU storage" for one of the customer's sites. */
export default defineEventHandler(async (event) => {
  const ctx = await hostingContext(event)
  const session = await requireSession(event)
  await rateLimit(event, { limit: 10, windowMs: 60 * 60_000, keyPrefix: 'hosting-eu-storage' })
  const { id } = await parseBody(event, bodySchema)
  return requestEuStorage(ctx, { subscriptionId: id, user: { id: session.user.id, email: session.user.email } })
})
