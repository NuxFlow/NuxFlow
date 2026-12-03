import { defineEventHandler } from 'h3'
import { destroySiteSession } from '../../../utils/site-auth'
import { accountsUrl, isCentralAuth } from '../../../utils/accounts-origin'
import { isForeignOriginRequest } from '../../../utils/csrf'

/** Ends an operator impersonation site session without touching the operator's global session. */
export default defineEventHandler(async (event) => {
  // Outside /api, so the CSRF middleware doesn't cover it: without this, any page (a sibling
  // tenant's, say) could sign a visitor out of this site with a cross-site form post.
  if (isForeignOriginRequest(event)) throw forbidden('Cross-origin request blocked')
  await destroySiteSession(event)
  return {
    ok: true,
    redirectUrl: isCentralAuth() ? accountsUrl('/admin/super/sites') : '/admin/super/sites',
  }
})
