import { defineEventHandler, getQuery, sendRedirect } from 'h3'
import { rateLimit } from '../../../utils/rate-limit'
import { startOAuthAuthorization } from '../../../utils/oauth/flow'

// Where an AI app sends the person to connect (server/utils/oauth/flow.ts, step 1).
export default defineEventHandler(async (event) => {
  const siteId = event.context.siteId
  if (!siteId || event.context.isAccountsHost) throw notFound()
  await rateLimit(event, { limit: 30, windowMs: 60_000, keyPrefix: 'oauth-authorize', perVisitor: true })
  const step = await startOAuthAuthorization(event, siteId, getQuery(event))
  return 'redirect' in step ? sendRedirect(event, step.redirect, 302) : step.page
})
