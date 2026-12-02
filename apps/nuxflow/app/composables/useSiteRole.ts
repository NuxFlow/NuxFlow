import { isTeamRole, roleAtLeast, type Role } from '~/utils/admin-nav'

/**
 * The signed-in person's role on this site, for hiding buttons they can't use (the server's
 * role checks are the real boundary — this only stops the UI offering a guaranteed 403).
 * Reads the same /api/v1/users/me state as the sidebar, fetching it if nothing has yet.
 */
export function useSiteRole() {
  const state = useAdminAccessState()
  if (state.value === undefined && import.meta.client) void fetchAdminAccess()
  const role = computed<Role | null>(() => state.value?.role ?? null)
  /** True when the role is a team role at least `min`. A super admin passes every check. */
  const can = (min: Role) => Boolean(state.value?.isSuperAdmin) || (isTeamRole(role.value) && roleAtLeast(role.value, min))
  return { role, can }
}
