import { defineEventHandler } from 'h3'
import { requireSuperAdmin } from '../../../../utils/permissions'
import { requireControlPlane } from '../../../../utils/control-plane'
import { requireHostingPlatform } from '../../../../utils/hosting-platform'
import { buildAdminCustomersReport } from '../../../../utils/hosting-customers'

/** Super Admin → Customers: owners, Stripe status, MRR, trials, past-due/paused, abandoned checkouts. */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  await requireSuperAdmin(event)
  await requireHostingPlatform(event)
  return buildAdminCustomersReport(event)
})
