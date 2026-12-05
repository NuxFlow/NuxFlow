import { defineEventHandler } from 'h3'
import { requireSiteId } from '../../../utils/site-context'
import { z } from 'zod'
import { ASSIGNABLE_ROLES } from '@nuxflow/db/roles'
import { requireRole } from '../../../utils/permissions'
import { rateLimit } from '../../../utils/rate-limit'
import { created } from '../../../utils/response'
import { assertWithinPlan, limitForRole } from '../../../utils/hosting-plans'
import { AlreadyOnSiteError, invitePerson } from '../../../utils/team-invites'
import { BULK_INVITE_MAX, type BulkInviteResult } from '../../../../shared/lib/team-types'

const oneSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.email(),
  role: z.enum(ASSIGNABLE_ROLES).default('viewer'),
})

// Several addresses, one role. Each address is checked here rather than by the schema, so
// one typo doesn't refuse the rest — it comes back as `failed`.
const bulkSchema = z.object({
  emails: z.array(z.string().trim().max(254)).min(1).max(BULK_INVITE_MAX),
  role: z.enum(ASSIGNABLE_ROLES).default('viewer'),
})

// Invites one person or several (team-invites.ts says what happens for new, unclaimed and
// existing accounts). The response says whether each email went out, so the admin isn't
// told "invited" for an invite nobody receives, and which kind of email it was. One
// address in the same route rather than a second route file: each new typed /api route
// brings `nuxt typecheck` closer to TS2589.
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const raw = await readBody<Record<string, unknown> | null>(event)

  if (raw && Array.isArray(raw.emails)) {
    // Fewer bulk runs than single invites: each one can send BULK_INVITE_MAX emails.
    await rateLimit(event, { limit: 3, windowMs: 60_000, keyPrefix: 'user-invite-bulk' })
    const body = await parseBody(event, bulkSchema)
    const emails = [...new Set(body.emails.map(e => e.toLowerCase()).filter(Boolean))]
    // The whole batch must fit the plan, before any account is made or email sent.
    await assertWithinPlan(event, limitForRole(body.role), emails.length)
    const results: BulkInviteResult[] = []
    for (const email of emails) {
      if (!z.email().safeParse(email).success) {
        results.push({ email, outcome: 'failed', message: 'That isn\'t a valid email address.' })
        continue
      }
      try {
        const res = await invitePerson(event, siteId, userId, { email, role: body.role })
        results.push({ email, outcome: res.emailKind === 'added' ? 'added' : 'invited', emailDelivery: res.emailDelivery })
      }
      catch (err) {
        if (err instanceof AlreadyOnSiteError) results.push({ email, outcome: 'already' })
        else {
          console.error('[invite] Bulk invite failed for one address:', err)
          results.push({ email, outcome: 'failed', message: 'Something went wrong inviting this address. Try it on its own.' })
        }
      }
    }
    return created(event, { results })
  }

  await rateLimit(event, { limit: 10, windowMs: 60_000, keyPrefix: 'user-invite' })
  const body = await parseBody(event, oneSchema)
  // Before any account is created or email sent.
  await assertWithinPlan(event, limitForRole(body.role))

  try {
    return created(event, await invitePerson(event, siteId, userId, body))
  }
  catch (err) {
    if (err instanceof AlreadyOnSiteError) conflict('This user is already a member of this site')
    throw err
  }
})
