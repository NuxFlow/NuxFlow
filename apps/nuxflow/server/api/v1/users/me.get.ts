import { defineEventHandler } from 'h3'
import { useDb } from '../../../utils/db'
import { getUserSiteRole, hasSuperAdminRole, isTeamRole } from '../../../utils/permissions'
import { isMemberPool } from '../../../utils/control-plane'
import { isHostingPlatform } from '../../../utils/hosting-platform'
import { isDemoMode } from '../../../utils/demo-mode'
import { isShopOn } from '../../../utils/shop'
import { canHandleOrders } from '../../../utils/order-admin'
import { getAiStatus } from '../../../utils/ai-sdk'
import { getSiteFeatures } from '../../../utils/site-features'
import { getPlanAllowedFeatures, getSitePlan } from '../../../utils/hosting-plans'
import { DEFAULT_SITE_FEATURES, intersectSiteFeatures } from '../../../../shared/lib/site-features'
import { hasStrongAuth, isStaff2faRequired } from '../../../utils/two-factor-policy'

export default defineEventHandler(async (event) => {
  const session = await requireSession(event)
  const db = useDb(event)
  const siteId = event.context.siteId

  const [siteRole, hasAnySuperAdminGrant, hostingPlatform, shop, ai, siteFeatures, sitePlan] = await Promise.all([
    siteId ? getUserSiteRole(db, session.user.id, siteId) : Promise.resolve(null),
    hasSuperAdminRole(db, session.user.id),
    isHostingPlatform(db),
    siteId ? isShopOn(event) : Promise.resolve(false),
    siteId ? getAiStatus(event) : Promise.resolve({ available: false, reason: 'unconfigured' as const }),
    siteId ? getSiteFeatures(event) : Promise.resolve({ ...DEFAULT_SITE_FEATURES }),
    siteId ? getSitePlan(db, siteId) : Promise.resolve(null),
  ])
  const planFeatures = getPlanAllowedFeatures(sitePlan)
  const features = intersectSiteFeatures(siteFeatures, planFeatures)
  // Matches requireSuperAdmin(): platform actions are only accepted on a site where the
  // caller holds super_admin, and never on a member pool.
  const isSuperAdmin = !isMemberPool() && siteRole?.role === 'super_admin'
  const effectiveRole = siteRole?.role ?? (hasAnySuperAdminGrant ? 'viewer' : null)
  const isTeam = isTeamRole(effectiveRole)
  const requiresTwoFactorSetup = Boolean(
    siteId
    && effectiveRole
    && (await isStaff2faRequired(event, effectiveRole))
    && !(await hasStrongAuth(db, session.user.id)),
  )

  // Mirrors requireAuth()'s access model (see permissions.ts): a real per-site role
  // wins, a super admin still reports a baseline 'viewer' with no local row (matches
  // their documented cross-site access), and anyone else genuinely has no access to
  // this site — reported as null rather than a fabricated 'viewer' that would
  // overstate what they can actually do.
  const impersonatedBy = (session.session as { impersonatedBy?: string | null } | undefined)?.impersonatedBy ?? null
  return {
    role: effectiveRole,
    isSuperAdmin,
    impersonating: Boolean(impersonatedBy),
    impersonatingUserEmail: impersonatedBy ? session.user.email : null,
    requiresTwoFactorSetup,
    /** The Super Admin hosting-platform switch (hosting-platform.ts) — shows Plans/Usage. */
    hostingPlatform: isTeam ? hostingPlatform : false,
    /** The site's shop is on (shop.ts) — shows Products in the admin menu. */
    shop,
    /** May open Admin → Orders: admins, and editors when the shop lets them (requireOrdersAccess()). */
    orders: siteId && isTeam ? await canHandleOrders(event, effectiveRole) : false,
    /** The public demo (demo-mode.ts) — the admin shows a banner saying what's switched off. */
    demo: isDemoMode(event),
    /** Whether AI features are enabled and have a configured provider on this site. */
    ai: isTeam ? ai : { available: false, reason: 'unconfigured' as const },
    /** Which optional admin modules are turned on for this site (plan ∩ Admin → Features). */
    features,
    /** Which optional admin modules are included in the site's hosting plan (`null` = all). */
    planFeatures: isTeam ? planFeatures : null,
  }
})
