import { defineEventHandler, getQuery, sendRedirect, setResponseHeader } from 'h3'
import { rateLimit } from '../../../utils/rate-limit'
import { finishOAuthCallback } from '../../../utils/oauth/flow'

// Back on the site from the accounts domain's Allow page (server/utils/oauth/flow.ts, step 3).
export default defineEventHandler(async (event) => {
  const siteId = event.context.siteId
  if (!siteId || event.context.isAccountsHost) throw notFound()
  await rateLimit(event, { limit: 30, windowMs: 60_000, keyPrefix: 'oauth-callback', perVisitor: true })
  setResponseHeader(event, 'Cache-Control', 'no-store')
  setResponseHeader(event, 'Referrer-Policy', 'no-referrer')
  const step = await finishOAuthCallback(event, siteId, getQuery(event))
  return 'redirect' in step ? sendRedirect(event, step.redirect, 302) : step.page
})
