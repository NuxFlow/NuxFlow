import { defineEventHandler, setResponseHeader } from 'h3'
import { z } from 'zod'
import { isForeignOriginRequest } from '../../../utils/csrf'
import { rateLimit } from '../../../utils/rate-limit'
import { decideOAuthConsent } from '../../../utils/oauth/flow'

// Allow or Deny on the Allow page. Not under /api, so the CSRF check is here: only the Allow
// page itself may answer, never another site's script.
const bodySchema = z.object({
  request: z.string().min(10).max(80),
  site: z.string().max(64).optional(),
  allow: z.boolean(),
  scopes: z.array(z.string().max(40)).max(10).default([]),
})

export default defineEventHandler(async (event): Promise<{ redirect: string }> => {
  if (isForeignOriginRequest(event)) forbidden('This can only be used on this site')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const session = await getAuthSession(event)
  if (!session) unauthorized('Sign in first')
  await rateLimit(event, { limit: 20, windowMs: 60_000, keyPrefix: 'oauth-consent' })
  const body = await parseBody(event, bodySchema)
  return decideOAuthConsent(event, { requestId: body.request, site: body.site, allow: body.allow, scopes: body.scopes }, { userId: session.user.id, sessionId: session.session.id })
})
