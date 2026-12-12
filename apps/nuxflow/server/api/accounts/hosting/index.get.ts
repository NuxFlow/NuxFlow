import { defineEventHandler } from 'h3'
import { isAccountsHost, isCentralAuth } from '../../../utils/accounts-origin'
import { hostingSignupOptions, hostingSignupsOpen, isHostingPlatform } from '../../../utils/hosting-platform'
import { hostingSitesDomain, listPublicPlans } from '../../../utils/hosting-billing'
import { useDb } from '../../../utils/db'
import { customDomainTarget, saasConfig } from '../../../utils/hosting-domains'
import { eventForSite, getPrimarySite } from '../../../utils/site-info'
import type { HostingSignupInfo } from '../../../../shared/lib/hosting-types'

/**
 * Is hosting sign-up open here, and what's for sale. Public, so the sign-up page can show
 * plans before anyone signs in. `enabled: false` (not a 404) lets the account page simply
 * leave its hosting link out. `signupsOpen: false` = the operator has paused new sign-ups.
 */
export default defineEventHandler(async (event): Promise<HostingSignupInfo> => {
  const db = useDb(event)
  const enabled = isCentralAuth() && isAccountsHost(event) && await isHostingPlatform(db) && !!hostingSitesDomain()
  if (!enabled) return { enabled: false as const, signupsOpen: false, sitesDomain: null, plans: [], termsUrl: null }
  // Paused sign-ups keep `enabled` (existing customers still need My hosting) but list no plans.
  const signupsOpen = await hostingSignupsOpen(db)
  const { termsUrl } = await hostingSignupOptions(db)
  const primary = await getPrimarySite(event)
  const primaryEvent = primary ? eventForSite(event, primary.id) : null
  const customDomains = primaryEvent ? !!(await saasConfig(primaryEvent)) && !!(await customDomainTarget(primaryEvent)) : false
  return { enabled: true as const, signupsOpen, sitesDomain: hostingSitesDomain(), plans: signupsOpen ? await listPublicPlans(db) : [], termsUrl, customDomains }
})
