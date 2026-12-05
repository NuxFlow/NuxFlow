import { sql } from 'drizzle-orm'

/**
 * A WHERE condition for a write that would take away one of a site's admins: true only
 * while the site has more than one admin (super admins count). Checked inside the write,
 * so two admins demoting or removing each other at the same moment can't both succeed and
 * leave the site with no admin. The routes still count first, for a clear message.
 */
export function lastAdminGuard(siteId: string) {
  return sql`(select count(*) from user_site_roles as other_admins where other_admins.site_id = ${siteId} and other_admins.role in ('admin', 'super_admin')) > 1`
}
