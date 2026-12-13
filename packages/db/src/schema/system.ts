import { sqliteTable, text, integer, index, uniqueIndex, primaryKey } from 'drizzle-orm/sqlite-core'
import { sql } from 'drizzle-orm'
import { sites } from './sites'
import { users } from './users'

export const themes = sqliteTable('themes', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  packageName: text('package_name').notNull(),
  name: text('name').notNull(),
  version: text('version').notNull(),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(false),
  hasCss: integer('has_css', { mode: 'boolean' }).notNull().default(false),
  // Bumped on every CSS publish (putThemeCSS in cf-env.ts) and folded into the KV key
  // the CSS is stored under (theme:{siteId}:{themeId}:css:v{cssVersion}) — see cf-env.ts
  // for why: publishing to the SAME key is subject to both this isolate's own 60s CSS
  // cache and KV's own eventual-consistency propagation on other isolates/colos, which
  // could compound to leave a visitor seeing stale theme CSS for up to ~2 minutes after a
  // publish. A version bump makes each publish a brand-new key that has only ever been
  // written once, so re-reading it is never stale — only the (much smaller, single,
  // well-understood) isolate-cache TTL on the version pointer itself remains.
  cssVersion: integer('css_version').notNull().default(0),
  settings: text('settings', { mode: 'json' }).$type<Record<string, unknown>>(),
  installedAt: text('installed_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_themes_site').on(t.siteId),
])

export const auditLogs = sqliteTable('audit_logs', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
  action: text('action').notNull(),
  resource: text('resource').notNull(),
  resourceId: text('resource_id'),
  before: text('before', { mode: 'json' }).$type<unknown>(),
  after: text('after', { mode: 'json' }).$type<unknown>(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  // Covers plain site_id-only lookups too (leftmost-prefix), so this replaces what was
  // a separate site_id-only index — GET /api/v1/audit-log filters by site_id and sorts
  // by created_at desc together, which a site_id-only index can't satisfy without a
  // separate sort step.
  index('idx_audit_logs_site_created').on(t.siteId, t.createdAt),
  index('idx_audit_logs_resource').on(t.resource, t.resourceId),
  index('idx_audit_logs_site_user').on(t.siteId, t.userId),
  index('idx_audit_logs_created').on(t.createdAt),
])

export const notifications = sqliteTable('notifications', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  data: text('data', { mode: 'json' }).$type<Record<string, unknown>>(),
  readAt: text('read_at'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_notifications_user_site').on(t.userId, t.siteId),
  index('idx_notifications_site_type_created').on(t.siteId, t.type, t.createdAt),
  index('idx_notifications_type_created').on(t.type, t.createdAt),
  index('idx_notifications_created').on(t.createdAt),
])

/**
 * Per-user, per-site opt-outs for notification delivery channels. Absence of a row means
 * the notification type's default (see NOTIFICATION_TYPES in server/utils/notify.ts).
 * Security alerts (`security.*`) ignore `email: false` — they're always emailed, since
 * the whole point is reaching the account owner when someone else may be in the account.
 */
export const notificationPreferences = sqliteTable('notification_preferences', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  email: integer('email', { mode: 'boolean' }).notNull().default(true),
  push: integer('push', { mode: 'boolean' }).notNull().default(true),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex('uq_notification_prefs').on(t.userId, t.siteId, t.type),
])


export const rateLimits = sqliteTable('rate_limits', {
  key: text('key').primaryKey(),
  count: integer('count').notNull().default(0),
  resetAt: text('reset_at').notNull(),
}, (t) => [
  index('idx_rate_limits_reset').on(t.resetAt),
])

export const notFoundLogs = sqliteTable('not_found_logs', {
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  path: text('path').notNull(),
  hits: integer('hits').notNull().default(1),
  lastReferer: text('last_referer'),
  firstSeenAt: text('first_seen_at').notNull().default(sql`(datetime('now'))`),
  lastSeenAt: text('last_seen_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  primaryKey({ columns: [t.siteId, t.path] }),
  index('idx_not_found_logs_site_hits').on(t.siteId, t.hits, t.lastSeenAt),
])

// Only used by a member pool (NUXT_POOL_ID set — see apps/nuxflow/server/utils/control-plane.ts):
// the platform settings its control plane sends it, since a pool has no primary site to
// hold them. Empty on every other install. Sensitive keys are stored encrypted with this
// pool's own secret, like site settings.
export const platformSettings = sqliteTable('platform_settings', {
  key: text('key').primaryKey(),
  value: text('value'),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
})

// Moving a site between the control plane and member pools (apps/nuxflow/server/utils/
// site-move-job.ts), one row per move, driven a step at a time by Super Admin → Sites.
// `moved_site_id` (not `site_id`: the site may not be in this database) and the pool ids
// are plain columns; null pool = the control plane. `cursor` is where copying has got to.
export const siteMoves = sqliteTable('site_moves', {
  id: text('id').primaryKey(),
  movedSiteId: text('moved_site_id').notNull(),
  siteName: text('site_name').notNull(),
  siteDomain: text('site_domain').notNull(),
  fromPool: text('from_pool'),
  toPool: text('to_pool'),
  /** locking → copying → checking → switching → cleaning → done; or failed / cancelled. */
  phase: text('phase').notNull(),
  cursor: text('cursor', { mode: 'json' }).$type<Record<string, unknown>>(),
  /** Rows per table on each side when they were compared. */
  counts: text('counts', { mode: 'json' }).$type<Record<string, unknown>>(),
  error: text('error'),
  /**
   * True when the two sides keep files in different R2 buckets (a pool with its own, or an
   * EU pool), found by a test write when the move starts: files are then copied too.
   */
  copyFiles: integer('copy_files', { mode: 'boolean' }).notNull().default(false),
  startedBy: text('started_by'),
  lockedAt: text('locked_at'),
  copyStartedAt: text('copy_started_at'),
  switchedAt: text('switched_at'),
  /** Claimed by the request doing a step, so two tabs never run the same step. */
  lockedUntil: text('locked_until'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, t => [
  // One unfinished move per site.
  uniqueIndex('idx_site_moves_active').on(t.movedSiteId).where(sql`${t.phase} not in ('done', 'cancelled')`),
])

// Only used by a control plane with member pools (apps/nuxflow/server/utils/site-directory.ts):
// every address a member pool serves, so the front-door router (packages/router) sends it
// there — it reads a KV copy of these rows. Addresses not listed go to the control plane.
// `pool_site_id` is the site's id in the pool's own D1: no FK, and deliberately not named
// `site_id` (the site isn't in this database, and this isn't tenant data).
export const siteDirectory = sqliteTable('site_directory', {
  hostname: text('hostname').primaryKey(),
  poolId: text('pool_id').notNull(),
  poolSiteId: text('pool_site_id').notNull(),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
})

// Keyed by (site_id, id), not id alone: `id` is the publisher's manifest id, and a global
// primary key meant only one site in the whole deployment could ever install a given
// plugin — the second tenant got a raw constraint error, and any tenant could squat a
// popular plugin's id (signed with their own key) to block every other site from it.
// No other table has a FK to this one, so a rebuild migration on it is safe.
export const dynamicPlugins = sqliteTable('dynamic_plugins', {
  id: text('id').notNull(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  version: text('version').notNull(),
  description: text('description').notNull().default(''),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(false),
  hasServer: integer('has_server', { mode: 'boolean' }).notNull().default(false),
  hasClient: integer('has_client', { mode: 'boolean' }).notNull().default(false),
  // SHA-256 hex of the raw (pre-base64) code stored in KV.
  // Verified on every retrieval to detect KV tampering.
  serverChecksum: text('server_checksum'),
  clientChecksum: text('client_checksum'),
  // Block field-schema metadata (CanvasBlockDefinition[] shape) — plain JSON, never
  // executed. Read directly by the trusted app (block picker, settings panel) so a
  // block's fields are known before any instance is ever rendered; the actual
  // rendering code (src/client.ts) only ever runs inside a sandboxed iframe. See
  // server/utils/plugin-signing.ts — checksummed and covered by the same ML-DSA-87
  // signature as the server/client code checksums.
  blockDefinitions: text('block_definitions', { mode: 'json' }).$type<Record<string, unknown>[]>(),
  definitionsChecksum: text('definitions_checksum'),
  // ML-DSA-87 publisher identity — stored on first install, verified on every update.
  // An empty string means the plugin pre-dates signing (should never occur post-launch).
  publisherPublicKey: text('publisher_public_key').notNull().default(''),
  signature: text('signature').notNull().default(''),
  installedAt: text('installed_at').notNull().default(sql`(datetime('now'))`),
  // What the plugin asks to be allowed to do (permissions) and the settings form it wants
  // the admin to fill in — the raw JSON text exactly as signed (see plugin-signing.ts), so a
  // restore can re-verify it byte for byte. Null = a plugin that asks for nothing.
  capabilities: text('capabilities'),
  capabilitiesChecksum: text('capabilities_checksum'),
  // The permissions an admin approved when enabling the plugin. The runtime only ever
  // hands a plugin what is in here (see server/utils/plugin-runtime.ts); an update that
  // asks for more switches the plugin off until an admin approves again.
  grantedPermissions: text('granted_permissions', { mode: 'json' }).$type<string[]>(),
  // Values for the plugin's declared settings. Secret fields are AES-GCM encrypted
  // (encryptText) and never returned to the browser.
  settingsValues: text('settings_values', { mode: 'json' }).$type<Record<string, unknown>>(),
  updatedAt: text('updated_at'),
}, (t) => [
  primaryKey({ columns: [t.siteId, t.id] }),
])

// A plugin's own key-value storage (the `storage` permission). Keyed by (site, plugin,
// key): a plugin only ever reaches rows under its own site and id — both come from the
// host-side props of the call, never from plugin code (see server/utils/plugin-api.ts).
// Deleted with the plugin; size and key-count caps are enforced in plugin-api.ts.
export const pluginStorage = sqliteTable('plugin_storage', {
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  pluginId: text('plugin_id').notNull(),
  key: text('key').notNull(),
  value: text('value').notNull(),
  size: integer('size').notNull(),
  expiresAt: text('expires_at'),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  primaryKey({ columns: [t.siteId, t.pluginId, t.key] }),
  index('idx_plugin_storage_expires').on(t.expiresAt),
])

// Pins a plugin id's publisher key per site, independent of the `dynamic_plugins` row
// lifecycle — a delete+reinstall (the only "update" path today, via `nuxflow plugin update`)
// must not silently let a different key take over a previously-trusted plugin id. Cleared
// only via the explicit trust-reset endpoint, for intentional publisher key rotation.
export const dynamicPluginTrust = sqliteTable('dynamic_plugin_trust', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  pluginId: text('plugin_id').notNull(),
  publisherPublicKey: text('publisher_public_key').notNull(),
  firstInstalledAt: text('first_installed_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex('idx_dynamic_plugin_trust_site_plugin').on(t.siteId, t.pluginId),
])

export const pushSubscriptions = sqliteTable('push_subscriptions', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  endpoint: text('endpoint').notNull(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_push_subs_site').on(t.siteId),
  index('idx_push_subs_user_site').on(t.userId, t.siteId),
])

// Anonymous visitor push subscriptions (not signed in). Kept separate from `push_subscriptions`
// so `sendPushToUser` only targets authenticated users while `broadcastPushToSite` reaches both.
export const visitorPushSubscriptions = sqliteTable('visitor_push_subscriptions', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  endpoint: text('endpoint').notNull(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex('idx_visitor_push_site_endpoint').on(t.siteId, t.endpoint),
  index('idx_visitor_push_site').on(t.siteId),
])

export interface AiGenerationPlanPage {
  title: string
  slug: string
  description: string
  contentItemId?: string
  error?: string
}

export const aiGenerationJobs = sqliteTable('ai_generation_jobs', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  prompt: text('prompt').notNull(),
  type: text('type', { enum: ['page', 'site'] }).notNull().default('page'),
  // One entry per page to generate. A 'page' job has a single entry whose title/slug are
  // filled in from the model's output. `contentItemId`/`error` record each page's outcome,
  // so the review screen can map drafts back to the plan and retry a failed page.
  plan: text('plan', { mode: 'json' }).$type<AiGenerationPlanPage[]>(),
  tone: text('tone'),
  // Lease held by whichever POST .../step request is currently doing this job's work (see
  // server/utils/site-generation.ts) — generation is driven one page per request by the
  // admin page, and this stops a second tab from generating the same page twice. A lease
  // left behind by a request that died simply expires.
  lockedUntil: text('locked_until'),
  status: text('status', { enum: ['planning', 'approved', 'generating', 'complete', 'failed'] }).notNull().default('planning'),
  generatedCount: integer('generated_count').notNull().default(0),
  totalCount: integer('total_count').notNull().default(0),
  contentItemIds: text('content_item_ids', { mode: 'json' }).$type<string[]>(),
  error: text('error'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_ai_gen_jobs_site').on(t.siteId),
  index('idx_ai_gen_jobs_user_site').on(t.userId, t.siteId),
])

// A starter site being installed on a site (apps/nuxflow/server/utils/starters/install.ts).
// Starters with images are installed a few files per request by the admin page, the same
// way AI site generation is, so this row carries the progress between requests. 'fresh'
// rows are made by seedNewSite() when a new site picks a catalog starter (its placeholder
// homepage is replaced); 'switch' rows by Admin → Starter sites (old pages become drafts).
// `manifest` is the starter's entry from the signed catalog, stored once verified, so
// every later step checks files against the same checksums.
export const starterInstalls = sqliteTable('starter_installs', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  // Plain column: whoever started it (or the new site's owner). Only used for authorship
  // of the starter's pages and the audit log, so a deleted account just leaves it dangling.
  userId: text('user_id'),
  starterId: text('starter_id').notNull(),
  mode: text('mode', { enum: ['fresh', 'switch'] }).notNull().default('switch'),
  status: text('status', { enum: ['pending', 'running', 'done', 'failed', 'cancelled'] }).notNull().default('pending'),
  manifest: text('manifest', { mode: 'json' }).$type<Record<string, unknown>>(),
  // demo.json image reference → uploaded URL, filled in as images are copied.
  imageUrls: text('image_urls', { mode: 'json' }).$type<Record<string, string>>(),
  imagesDone: integer('images_done').notNull().default(0),
  imagesTotal: integer('images_total').notNull().default(0),
  lockedUntil: text('locked_until'),
  error: text('error'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  // One unfinished install per site.
  uniqueIndex('idx_starter_installs_open').on(t.siteId).where(sql`${t.status} in ('pending', 'running')`),
])

// Per-site usage, one row per site + UTC day + metric (apps/nuxflow/server/utils/usage.ts).
// Two kinds of metric share it: events (page views, server renders, API requests, AI calls,
// emails) are added to through the day, buffered per isolate and upserted at most once a
// minute; snapshots (storage bytes, content items, team/site members, plugins) are
// overwritten by the nightly usage-snapshot task. Backs Super Admin → Usage, and later the
// hosting-plan limits. Pruned after 400 days by prune-old-data.
export const siteUsageDaily = sqliteTable('site_usage_daily', {
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  day: text('day').notNull(), // YYYY-MM-DD (UTC)
  metric: text('metric').notNull(),
  value: integer('value').notNull().default(0),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  primaryKey({ columns: [t.siteId, t.day, t.metric] }),
  index('idx_site_usage_daily_day').on(t.day),
  index('idx_site_usage_daily_metric_day').on(t.metric, t.day),
])

// Daily per-site hit counts for known search-engine and AI crawlers (see
// apps/nuxflow/server/utils/seo.ts's KNOWN_CRAWLERS and crawler-tracking.ts). One row per
// site+UTC day+bot, incremented with an upsert — a counter table rather than a row per hit,
// so a busy crawler costs one small row a day instead of thousands. Backs the "Crawler
// activity" view on Admin → SEO; pruned after 90 days by prune-old-data.
export const crawlerHits = sqliteTable('crawler_hits', {
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  day: text('day').notNull(), // YYYY-MM-DD (UTC)
  bot: text('bot').notNull(),
  category: text('category').notNull(), // 'search' | 'ai-training' | 'ai-search' | 'ai-user'
  hits: integer('hits').notNull().default(0),
  lastPath: text('last_path'),
  lastSeenAt: text('last_seen_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  primaryKey({ columns: [t.siteId, t.day, t.bot] }),
  index('idx_crawler_hits_day').on(t.day),
])

// Links from published pages to other websites, and whether they still work (SEO audit
// C9). Admin → SEO → Audit adds the links it finds (and removes ones no page has any
// more); the hourly outbound-link-check task fetches the due ones
// (apps/nuxflow/server/utils/outbound-links.ts). A link counts as broken after two failed
// checks in a row, so one bad moment on the other site isn't reported. Derived data: not
// in the per-site backup, rebuilt by the next audit.
export const outboundLinks = sqliteTable('outbound_links', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  // The last check's HTTP status; null when it failed before an answer (see error).
  statusCode: integer('status_code'),
  error: text('error'),
  // Failed checks in a row; 0 = working (or not checked yet, see checkedAt).
  failures: integer('failures').notNull().default(0),
  checkedAt: text('checked_at'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex('idx_outbound_links_site_url').on(t.siteId, t.url),
  index('idx_outbound_links_checked').on(t.checkedAt),
])

// Server-side proof-of-consent record — written by POST /api/public/consent, which both
// consent UIs (apps/nuxflow/app/components/public/CookieConsent.vue and
// packages/canvas/src/blocks/CanvasBlockGdpr.vue) call as a best-effort side effect
// whenever a visitor makes a choice via the shared nuxflow_consent cookie. Before this
// existed, the ONLY record of a visitor's consent choice was that single cookie sitting in
// their own browser — nothing here could demonstrate what consent was given if a visitor's
// cookie was cleared, expired, or if the operator was ever asked to show compliance
// (GDPR Article 7(1): the controller must be able to demonstrate that consent was given).
// Deliberately NOT linked to a specific visitor: no userId, no IP address, no cookie/session
// identifier — recording enough to demonstrate that consent capture happened and what was
// shown/granted, without turning a consent-proof mechanism into its own additional
// personal-data collection point. `userAgent` alone doesn't identify a person the way an IP
// or account ID would, and is kept only to help distinguish bot/crawler noise later.
export const consentLogs = sqliteTable('consent_logs', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  analytics: integer('analytics', { mode: 'boolean' }).notNull(),
  marketing: integer('marketing', { mode: 'boolean' }).notNull(),
  consentId: text('consent_id'),
  policyVersion: text('policy_version'),
  userAgent: text('user_agent'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_consent_logs_site_created').on(t.siteId, t.createdAt),
  index('idx_consent_logs_created').on(t.createdAt),
  index('idx_consent_logs_site_consent_id').on(t.siteId, t.consentId),
])

// Virtual FTS5 table, backfill, and sync triggers — created via raw SQL in migration,
// not via Drizzle (drizzle-kit can't express virtual tables or triggers).
// See migrations/0000_initial_schema.sql. Kept in sync automatically by AFTER
// INSERT/UPDATE/DELETE triggers on content_items — no application code indexes
// content explicitly; only published + public items are searchable.
