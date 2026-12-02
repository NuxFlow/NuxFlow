import { defineEventHandler } from 'h3'
import { destroySiteSession } from '../../../utils/site-auth'
import { accountsUrl, isCentralAuth } from '../../../utils/accounts-origin'

/** Ends an operator impersonation site session without touching the operator's global session. */
export default defineEventHandler(async (event) => {
  await destroySiteSession(event)
  return {
    ok: true,
    redirectUrl: isCentralAuth() ? accountsUrl('/admin/super/sites') : '/admin/super/sites',
  }
})
