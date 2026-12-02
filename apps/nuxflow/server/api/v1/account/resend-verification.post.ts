import { defineEventHandler } from 'h3'
import { eq } from 'drizzle-orm'
import { users } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { getOrCreateBetterAuth } from '../../../utils/better-auth'
import { rateLimit } from '../../../utils/rate-limit'

/**
 * Authenticated resend of the account email-verification link. Better Auth's public
 * `/api/auth/send-verification-email` stays blocked in 04.auth-override.ts so unauthenticated
 * callers cannot spam arbitrary addresses.
 */
export default defineEventHandler(async (event) => {
  const { user } = await requireAccountSession(event)
  await rateLimit(event, { limit: 3, windowMs: 15 * 60_000, keyPrefix: 'resend-verification' })

  const row = await useDb(event).query.users.findFirst({
    where: eq(users.id, user.id),
    columns: { email: true, emailVerified: true },
  })
  if (!row) throw notFound('Account not found')
  if (row.emailVerified) return { success: true, alreadyVerified: true }

  const auth = await getOrCreateBetterAuth(event)
  await auth.api.sendVerificationEmail({
    body: { email: row.email, callbackURL: '/account?verified=1' },
  })
  return { success: true, alreadyVerified: false }
})
