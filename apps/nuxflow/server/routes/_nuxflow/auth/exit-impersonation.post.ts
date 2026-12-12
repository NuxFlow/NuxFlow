import { defineEventHandler } from 'h3'
import { getPrimarySite } from '../../../utils/site-info'
import { destroySiteSession, siteOriginForDomain } from '../../../utils/site-auth'
import { isForeignOriginRequest } from '../../../utils/csrf'

/** Ends an operator impersonation site session without touching the operator's global session. */
export default defineEventHandler(async (event) => {
  // Outside /api, so the CSRF middleware doesn't cover it: without this, any page (a sibling
  // tenant's, say) could sign a visitor out of this site with a cross-site form post.
  if (isForeignOriginRequest(event)) throw forbidden('Cross-origin request blocked')
  await destroySiteSession(event)
  // Super Admin lives on the primary site, never on the accounts origin (which serves no
  // admin pages). On the primary site itself a relative path is enough.
  const primary = await getPrimarySite(event)
  const here = event.context.siteId
  const redirectUrl = primary && primary.id !== here ? `${siteOriginForDomain(primary.domain)}/admin/super/sites` : '/admin/super/sites'
  return { ok: true, redirectUrl }
})
