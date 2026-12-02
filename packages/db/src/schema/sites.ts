import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { sql } from 'drizzle-orm'

// Target of `ON DELETE CASCADE` FKs from nearly every other table in this schema
// (site_settings, content_types, content_items, taxonomies, menus, redirects, comments,
// forms, media, media_folders, video_assets, membership_tiers, subscriptions,
// user_site_roles, api_keys, and several more in system.ts) — SQLite's `DROP TABLE`
// performs an implicit whole-table `DELETE` that "may invoke foreign key actions"
// (sqlite.org/foreignkeys.html), so a future drizzle-kit table-rebuild migration on
// `sites` (triggered by dropping/renaming a column, changing a column's type, adding a
// FK to an already-existing column, or adding NOT NULL without every row already
// satisfying it) would silently cascade-delete every row in every one of those tables,
// for every site, with no error to catch it. Before running such a migration against
// `sites`, verify against a real Cloudflare D1 deploy first (wrangler dev's local D1
// emulation does not reproduce this — see the "General lesson" in CLAUDE.md's Database
// layer section), or hand-write the migration to avoid drizzle-kit's rebuild strategy
// entirely. See also `taxonomyTerms.parentId`/`comments.parentId`/`mediaFolders.parentId`
// (content.ts, media.ts) and `media.folderId` for the sibling landmine on self-/cross-
// referencing columns, which are plain columns with no DB-level FK for exactly this
// reason — and `users`/`contentItems`/`contentTypes`/`taxonomies`/`taxonomyTerms`/
// `membershipTiers` for the same cascade-target risk on a smaller scale.
export const sites = sqliteTable('sites', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  domain: text('domain').notNull().unique(),
  locale: text('locale').notNull().default('en'),
  timezone: text('timezone').notNull().default('UTC'),
  status: text('status', { enum: ['active', 'maintenance', 'suspended'] }).notNull().default('active'),
  setupCompleted: integer('setup_completed', { mode: 'boolean' }).notNull().default(false),
  setupTokenHash: text('setup_token_hash'),
  // The platform operator's own site — the one created by the first-ever install, where
  // Super Admin lives. Only it inherits the deployment's own payment and email-provider
  // credentials from env vars (see PLATFORM_ONLY_ENV_KEYS in server/utils/settings.ts);
  // every other site configures its own, so tenants never charge customers into the
  // operator's Stripe account or send mail through the operator's provider account.
  isPrimary: integer('is_primary', { mode: 'boolean' }).notNull().default(false),
  // The site's hosting plan (hosting.ts). Null = the built-in unlimited plan. A plain
  // column with no DB-level FK on purpose: adding a FK here would need a rebuild of this
  // table (see the comment above). Deleting a plan moves its sites back to null in code.
  hostingPlanId: text('hosting_plan_id'),
  /** Private notes written by the platform operator (Super Admin → Sites). Never shown to site admins or exported in backups. */
  operatorNotes: text('operator_notes'),
  suspendedReason: text('suspended_reason'),
  emailDisabled: integer('email_disabled', { mode: 'boolean' }).notNull().default(false),
  settings: text('settings', { mode: 'json' }).$type<Record<string, unknown>>(),
  /**
   * Set only while the site is being moved between a hosting platform's control plane and
   * its member pools (apps/nuxflow/server/utils/site-move.ts): `outgoing` = the live copy,
   * locked (visitors see the maintenance page, changes are refused); `incoming` = the copy
   * being written in its new home, served nowhere yet; `moved` = the old copy after the
   * switch, removed shortly afterwards. Null on every ordinary site.
   */
  moveState: text('move_state', { enum: ['outgoing', 'incoming', 'moved'] }),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  // At most one primary site.
  uniqueIndex('idx_sites_primary').on(t.isPrimary).where(sql`${t.isPrimary} = 1`),
  index('idx_sites_closed').on(t.id).where(sql`${t.status} = 'suspended' OR ${t.moveState} IS NOT NULL`),
])

export const siteSettings = sqliteTable('site_settings', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  value: text('value', { mode: 'json' }).$type<unknown>(),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex('idx_site_settings_site_key').on(t.siteId, t.key),
  // Finding every site with a setting switched on (the chatbot index task, every minute).
  index('idx_site_settings_key').on(t.key, t.siteId),
  // A site's inbound email handle routes mail for <handle>+<mailbox>@<platform domain>
  // by value across every site (server/utils/inbound-email.ts), so it must be unique.
  uniqueIndex('idx_site_settings_inbound_handle').on(t.value).where(sql`${t.key} = 'email.inbound_handle'`),
])
