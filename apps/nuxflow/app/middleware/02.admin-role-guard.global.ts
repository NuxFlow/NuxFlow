import { findNavRule, canAccessNavItem, isOutsidePlan, isTeamRole } from '~/utils/admin-nav'
import { fetchAdminAccess } from '~/composables/useAdminAccess'

// Bounces direct navigation to an /admin section the current user's role can't use
// (e.g. a 'viewer' typing /admin/users into the address bar) to a friendly "access
// denied" page instead of letting the page render and silently fail its own $fetch
// calls. Presentation-layer only — server-side requireRole()/requireSuperAdmin() is
// still the real boundary; see app/utils/admin-nav.ts for the shared rule table.
//
// Deliberately does NOT gate on useUserSession().loggedIn: that reads the useState
// 01.session.global.ts populates. Global middleware files run in filename order (the
// 00./01./02. prefixes make that order explicit — see 00.setup-guard.global.ts's own
// note on why setup-guard runs first), so session state IS already populated by the
// time this runs today — but fetchAdminAccess() below still does its own independent
// authenticated fetch rather than depending on that ordering, so this file keeps
// working correctly even if the numbering above ever changes. A null result already
// means "no session" (GET /api/v1/users/me 401s), so there's no separate loggedIn
// check to get out of sync in the first place.
export default defineNuxtRouteMiddleware(async (to) => {
  if (!to.path.startsWith('/admin')) return
  if (to.path === '/admin/forbidden') {
    await fetchAdminAccess()
    return
  }

  const access = await fetchAdminAccess()
  if (!access) return // no session — app/middleware/auth.ts (page-level) handles the /login redirect

  // Members (public sign-up, memberships) aren't the site's team: the admin API refuses
  // them everywhere, so send them to their own account page rather than a broken admin.
  if (access.role === 'member' && !access.isSuperAdmin) {
    return navigateTo('/account', { external: true })
  }
  // Signed-in users with no role on this site get the forbidden ("no access to this site") screen.
  if (!isTeamRole(access.role) && !access.isSuperAdmin) {
    return navigateTo('/admin/forbidden')
  }

  const rule = findNavRule(to.path)
  if (!rule) return // no configured rule for this path — allow; server still enforces the real boundary

  if (!canAccessNavItem(rule, access)) {
    // Hosting pages with the hosting switch off: say where to turn it on (QA GAP-020).
    if (rule.hostingOnly && !access.hostingPlatform && access.isSuperAdmin) return navigateTo('/admin/forbidden?reason=hosting')
    // A section the plan leaves out says so, rather than blaming the role (QA BUG-051).
    return navigateTo(isOutsidePlan(rule, access) && isTeamRole(access.role) ? '/admin/forbidden?reason=plan' : '/admin/forbidden')
  }
})
