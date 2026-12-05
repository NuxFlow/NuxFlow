import { defineEventHandler } from 'h3'
import { requireSiteId } from '../../../utils/site-context'
import { z } from 'zod'
import { ASSIGNABLE_ROLES } from '@nuxflow/db/roles'
import { requireRole } from '../../../utils/permissions'
import { rateLimit } from '../../../utils/rate-limit'
import { created } from '../../../utils/response'
import { assertWithinPlan, limitForRole } from '../../../utils/hosting-plans'
import { AlreadyOnSiteError, invitePerson } from '../../../utils/team-invites'

const bodySchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.email(),
  role: z.enum(ASSIGNABLE_ROLES).default('viewer'),
})

// Invites one person (team-invites.ts says what happens for new, unclaimed and existing
// accounts). The response says whether the email went out, so the admin isn't told
// "invited" for an invite nobody receives, and which kind of email it was.
export default defineEventHandler(async (event) => {
  await rateLimit(event, { limit: 10, windowMs: 60_000, keyPrefix: 'user-invite' })
  const { userId } = await requireRole(event, 'admin')
  const siteId = requireSiteId(event)

  const body = await parseBody(event, bodySchema)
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
