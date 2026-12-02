import { defineEventHandler, getQuery, sendRedirect, setResponseHeaders, setResponseStatus } from 'h3'
import { consumeSiteAuthCode, createSiteSession } from '../../../utils/site-auth'
import { getSiteInfo } from '../../../utils/site-info'
import { useDb } from '../../../utils/db'
import { isMemberPool } from '../../../utils/control-plane'
import { signInThroughControlPlane } from '../../../utils/pool-session'

/**
 * Consumes a single-use, 60-second operator impersonation code issued by
 * `POST /api/v1/admin/sites/:id/impersonate`, creates a host-only site session for the
 * customer's account on this site, and redirects to `/admin`.
 */
export default defineEventHandler(async (event) => {
  const siteId = event.context.siteId
  if (!siteId) throw notFound('Unknown site')

  const query = getQuery(event)
  const code = typeof query.code === 'string' ? query.code.trim() : ''
  if (!code) throw badRequest('Missing sign-in code')

  const site = await getSiteInfo(event, siteId)
  if (!site) throw notFound('Unknown site')

  const redirectUri = `impersonate:${site.domain}`
  const grant = isMemberPool()
    ? await signInThroughControlPlane(event, { code, siteId, redirectUri })
    : await consumeSiteAuthCode(useDb(event), code, siteId, redirectUri)

  if (!grant) {
    setResponseStatus(event, 400)
    setResponseHeaders(event, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Link expired</title></head><body style="font-family:system-ui,sans-serif;padding:2rem;text-align:center"><h1>Sign-in link expired</h1><p>This one-time operator sign-in link has already been used or expired. Generate a fresh one from Super Admin → Sites.</p></body></html>'
  }

  await createSiteSession(event, {
    userId: grant.userId,
    siteId,
    parentSessionId: grant.parentSessionId,
    impersonatedBy: grant.impersonatedBy ?? null,
  })
  return sendRedirect(event, '/admin', 302)
})
