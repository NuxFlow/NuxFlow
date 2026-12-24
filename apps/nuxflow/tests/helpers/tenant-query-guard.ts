/**
 * Tenant query guard — fails the integration run when server code reads or changes a
 * site-scoped table without filtering by `site_id`.
 *
 * Every site's rows share one D1 database, so a query that forgets `site_id` can show or
 * change another tenant's data. This checks the SQL that actually runs, not how the code
 * is written: `getCurrentTestDb()` hands server code (anything that reached it through a
 * `server/` frame, i.e. the mocked `useDb()`) a Drizzle instance whose logger passes every
 * statement through `checkStatement()`. Test code's own seeding and assertions get the
 * plain instance and are never checked.
 *
 * The rule, per statement:
 *   - INSERTs are exempt (they write `site_id`, they don't filter on it).
 *   - Any other statement that names a table with a `site_id` column must compare
 *     `site_id` somewhere (`site_id = ?`, `site_id IN (...)`, a join on `a.site_id = b.site_id`).
 *   - Otherwise it must match an ALLOWLIST entry below, by the file that called `useDb()`
 *     and the tables involved.
 *
 * Known limits: one `site_id` comparison anywhere in the statement satisfies it, even when
 * several site-scoped tables are joined; queries built from a `db` the test passed in
 * directly, and raw `getD1()` SQL (whole-database export/stats, the migration runner — all
 * cross-site by design), aren't seen.
 */
import { getTableColumns, getTableName, is } from 'drizzle-orm'
import { SQLiteTable } from 'drizzle-orm/sqlite-core'
import * as schema from '@nuxflow/db/schema'

interface AllowlistEntry {
  /**
   * Path of the file that called useDb(), relative to apps/nuxflow (e.g.
   * 'server/scheduled/publish-scheduled.ts'). Omit only together with `match`, for a
   * shared helper whose one cross-site query is reached from many routes.
   */
  file?: string
  /** Narrows the entry to statements matching this pattern. */
  match?: RegExp
  /** Site-scoped tables this entry covers ('*' for all). A statement passes only if all its unfiltered site-scoped tables are listed. */
  tables: string[]
  /** Why this query is cross-site on purpose. Required, and must be understandable on its own. */
  reason: string
}

/**
 * Queries that are cross-site on purpose. Every new cross-site query needs an entry here
 * with a reason — if the reason is hard to write, the query probably needs a `site_id`
 * filter instead.
 */
export const ALLOWLIST: AllowlistEntry[] = [
  // ── The Trash (content-trash.ts): the nightly task finds expired items on every site ──
  {
    file: 'server/scheduled/empty-trash.ts',
    match: /where \("content_items"\."status" = \? and "content_items"\."trashed_at" < \?\)/,
    tables: ['content_items'],
    reason: 'emptyExpiredTrash() lists items whose 30 days in the Trash are up across all sites, then deletes each with its own site id.',
  },
  // ── Product variants (products.ts): ids are made in the editor and are global keys ──
  {
    match: /^select "id" from "product_variants" where "product_variants"\."id" in \(/,
    tables: ['product_variants'],
    reason: 'planProductSave(): a variant id sent for a new variant must not already belong to any product on any site, or saving would take that row over.',
  },
  // ── Customers' own domains (hosting-domains.ts): a hostname belongs to one site at most ──
  {
    match: /from "site_domains" "siteDomains" where "siteDomains"\."hostname" = \?/,
    tables: ['site_domains'],
    reason: 'A domain can be connected to only one site: adding one, or giving a site a new main domain, checks it against every site.',
  },
  {
    file: 'server/utils/hosting-domains.ts',
    match: /from "site_domains" where \("site_domains"\."kind" = \? and "site_domains"\."cf_custom_hostname_id" is not null/,
    tables: ['site_domains'],
    reason: "checkPendingCustomDomains(): the hourly check of every site's custom domains (pending and periodic live re-checks).",
  },
  {
    file: 'server/utils/site-move.ts',
    match: /union select hostname as host from site_domains where hostname in \(.*\) and site_id != \?/,
    tables: ['site_domains'],
    reason: 'takenHosts(): before moving a site in, whether any other site in this database already uses its addresses.',
  },
  // ── Accounts are global; these ask about a person across every site ──────────────
  {
    match: /from "user_site_roles" "userSiteRoles" where \("userSiteRoles"\."user_id" = \? and "userSiteRoles"\."role" = \?\)/,
    tables: ['user_site_roles'],
    reason: 'hasSuperAdminRole() (permissions.ts): a super_admin grant on any site makes someone a platform operator.',
  },
  {
    match: /from "user_site_roles" "userSiteRoles" where \("userSiteRoles"\."user_id" = \? and "userSiteRoles"\."role" not in/,
    tables: ['user_site_roles'],
    reason: 'isUnclaimedAccount() (user-provisioning.ts): an account is unclaimed only if it holds no staff role on any site.',
  },
  {
    file: 'server/utils/site-deletion.ts',
    tables: ['user_site_roles', 'site_invitations'],
    reason: "Finds which of a deleted site's users still belong to (or are invited to) other sites, so their accounts are kept.",
  },
  {
    file: 'server/api/v1/account/data-export.get.ts',
    tables: ['api_keys', 'appointments', 'audit_logs', 'chat_conversations', 'class_pass_holdings', 'comments', 'content_items', 'email_messages', 'event_rsvps', 'form_submissions', 'mailboxes', 'mailing_list_subscribers', 'media', 'notification_preferences', 'order_lines', 'orders', 'site_sessions', 'subscriptions'],
    reason: "Data export (GDPR): the signed-in person's own data, from every site they use.",
  },
  {
    file: 'server/api/v1/account/index.delete.ts',
    tables: ['form_submissions', 'mailing_list_subscribers'],
    reason: "Account deletion (GDPR Art. 17): erases the user's form uploads and mailing-list subscriptions across every site they belong to.",
  },
  {
    file: 'server/utils/account-data.ts',
    tables: ['api_keys', 'appointments', 'audit_logs', 'chat_conversations', 'class_pass_holdings', 'comments', 'content_items', 'email_messages', 'event_resources', 'event_rsvps', 'form_submissions', 'mailboxes', 'mailing_list_subscribers', 'media', 'notification_preferences', 'order_lines', 'orders', 'site_sessions', 'subscriptions', 'user_site_roles'],
    reason: "Account deletion/export in a member pool (account-data.ts, reached from the control plane): the person's own data on every site in the pool.",
  },
  {
    file: 'server/utils/security-alerts.ts',
    tables: ['notifications'],
    reason: "New-device check: a person's earlier sign-in alerts are their device history, across every site.",
  },
  {
    file: 'server/utils/site-auth.ts',
    tables: ['site_auth_codes', 'site_sessions'],
    reason: 'Sign-in codes and site sessions are looked up by the hash of a secret only their holder has; the site is checked on the row found.',
  },
  {
    file: 'server/routes/_nuxflow/auth/callback.get.ts',
    tables: ['site_auth_codes'],
    reason: 'Sign-in callback: consumeSiteAuthCode() looks the code up by the hash of a secret only its holder has, then checks the site on the row found.',
  },
  {
    file: 'server/utils/oauth/flow.ts',
    tables: ['site_auth_codes'],
    reason: 'Connecting an app under central sign-in: same handoff as callback.get.ts — consumeSiteAuthCode() finds the code by the hash of its secret, then checks the site and redirect URI.',
  },
  {
    file: 'server/api/v1/admin/customers/[userId]/ban.post.ts',
    tables: ['site_sessions'],
    reason: 'Super Admin banning an account signs that person out of every site at once (accounts are global).',
  },
  {
    file: 'server/routes/_nuxflow/auth/impersonate.get.ts',
    tables: ['site_auth_codes'],
    reason: 'Operator impersonation callback: same as callback.get.ts — consumeSiteAuthCode() finds the code by the hash of its secret, then checks the site and redirect URI on the row found.',
  },
  {
    file: 'server/pool-host/control-plane-entrypoint.ts',
    tables: ['site_auth_codes'],
    reason: 'A member pool redeeming a sign-in code (pool-sign-in.ts): looked up by the hash of the secret, then the site and the calling pool are checked on the row found.',
  },
  {
    file: 'server/utils/pool-session.ts',
    tables: ['user_site_roles', 'site_invitations'],
    reason: "Member pool sign-in: a person who lost the platform's super-admin role loses it on every site in the pool, and once their address is verified every pending invitation they hold in the pool becomes a role (as the control plane does at password reset).",
  },
  {
    file: 'server/utils/inbound-email.ts',
    match: /from "site_settings" "siteSettings" where \("siteSettings"\."key" = \? and "siteSettings"\."value" = \?\)/,
    tables: ['site_settings'],
    reason: 'Inbound mail to the shared platform domain finds its site by the unique inbound handle.',
  },

  {
    file: 'server/api/v1/admin/email-usage.get.ts',
    tables: ['email_log'],
    reason: 'Super Admin → Email: outbound email summary and searchable send log across every site (requireSuperAdmin).',
  },
  {
    file: 'server/api/v1/admin/usage/index.get.ts',
    tables: ['site_usage_daily'],
    reason: 'Super Admin → Usage: one month of usage for every site (requireSuperAdmin).',
  },
  {
    file: 'server/utils/usage-report.ts',
    tables: ['site_usage_daily'],
    reason: "Super Admin → Usage's monthly report (usage-report.ts), on the control plane or in a member pool asked by it: every site's month at once.",
  },

  // ── Scheduled jobs that run once for the whole installation ──────────────────────
  {
    file: 'server/scheduled/appointment-reminders.ts',
    tables: ['appointments', 'sites', 'site_settings'],
    reason: 'dueReminders(): the hourly reminders for confirmed appointments on every open site, timed by each site’s own settings.',
  },
  {
    file: 'server/scheduled/appointment-busy-sync.ts',
    tables: ['site_settings', 'sites'],
    reason: 'syncAppointmentBusyCalendars(): the hourly refresh of every site’s linked appointments calendar that is due.',
  },
  {
    file: 'server/utils/availability.ts',
    match: /from "availability_feeds" "availabilityFeeds" where \(\("availabilityFeeds"\."last_synced_at" is null or/,
    tables: ['availability_feeds', 'sites'],
    reason: 'syncDueFeeds(): the hourly sync of the followed holiday-let calendars that are due, on every site.',
  },
  {
    file: 'server/scheduled/chatbot-index.ts',
    match: /"site_settings"\."key" = \? and json_extract\(/,
    tables: ['site_settings', 'sites', 'content_items', 'chat_knowledge'],
    reason: 'sitesNeedingChatIndex(): every minute, which sites with the chatbot switched on changed since their last index sync (grouped by site).',
  },
  {
    file: 'server/scheduled/event-bookings.ts',
    tables: ['event_rsvps', 'sites', 'content_items'],
    reason: 'Hourly job across every site: places whose time has run out, and reminders timed by each booking’s own event.',
  },
  {
    file: 'server/scheduled/publish-scheduled.ts',
    tables: ['content_items', 'content_types'],
    reason: 'Every-minute job that publishes scheduled items on every site.',
  },
  {
    file: 'server/scheduled/search-index-rebuild.ts',
    tables: ['content_items', 'sites'],
    reason: 'Every-minute job that re-embeds every site\'s published pages into the shared Vectorize index after it changes (each vector is namespaced by its own site), and once backfills every site\'s full page text into the keyword search index.',
  },
  {
    file: 'server/api/v1/admin/search-index/index.get.ts',
    tables: ['content_items', 'sites'],
    reason: 'Super Admin: how many published pages, across every site, the shared smart-search index should hold.',
  },
  {
    file: 'server/api/v1/admin/search-index/rebuild.post.ts',
    tables: ['content_items', 'sites'],
    reason: 'Super Admin: same count as the status view, returned after restarting the rebuild.',
  },
  {
    file: 'server/scheduled/prune-old-data.ts',
    tables: ['ai_generation_jobs', 'appointments', 'audit_logs', 'chat_conversations', 'comments', 'consent_logs', 'content_presence', 'crawler_hits', 'email_log', 'email_messages', 'event_rsvps', 'form_submissions', 'gallery_picks', 'mailing_list_subscribers', 'not_found_logs', 'notifications', 'oauth_requests', 'oauth_tokens', 'orders', 'plugin_storage', 'site_auth_codes', 'site_invitations', 'site_sessions', 'site_settings', 'site_usage_daily', 'starter_installs'],
    reason: 'Nightly retention clean-up for every site.',
  },
  {
    file: 'server/scheduled/shop-holds.ts',
    tables: ['orders'],
    reason: 'The every-minute sweep: shop checkouts on every site whose stock hold has run out without payment. The stock of each one is then given back by its own site_id.',
  },
  {
    file: 'server/scheduled/reconcile-stuck-videos.ts',
    tables: ['video_assets'],
    reason: 'Marks video uploads stuck in processing as failed, on every site.',
  },
  {
    file: 'server/utils/video-usage.ts',
    tables: ['video_assets'],
    reason: "Hourly: counts minutes watched of every site's videos in the platform's Stream account and pauses or resumes them against each site's plan.",
  },
  {
    file: 'server/scheduled/stale-content-scan.ts',
    tables: ['content_items', 'notifications', 'site_settings'],
    reason: 'Nightly scan for stale published content on every site (reading per-site content.stale_days overrides).',
  },
  {
    file: 'server/scheduled/usage-snapshot.ts',
    tables: ['chat_chunks', 'chat_knowledge', 'chat_messages', 'comments', 'content_items', 'dynamic_plugins', 'email_messages', 'form_submissions', 'media', 'plugin_storage', 'product_variants', 'site_invitations', 'user_site_roles'],
    reason: "Nightly usage totals (and database size): one grouped query per table for every site's row at once.",
  },
  {
    file: 'server/utils/ai-allowance.ts',
    tables: ['site_usage_daily'],
    reason: "Platform-wide daily AI cap: today's AI credits summed across every customer site.",
  },
  {
    file: 'server/utils/site-directory.ts',
    tables: ['site_domains'],
    reason: "Router directory sync (control plane): an address any of this control plane's own sites uses must never be routed to a pool.",
  },
  {
    file: 'server/pool-host/entrypoint.ts',
    tables: ['site_domains'],
    reason: "A member pool's private admin RPC lists every site in the pool, with its extra addresses, for its control plane.",
  },
  {
    file: 'server/api/v1/admin/platform/index.get.ts',
    tables: ['site_usage_daily'],
    reason: "Super Admin → Platform shows today's AI credits across every customer site (requireSuperAdmin).",
  },
  {
    file: 'server/scheduled/plan-usage-alerts.ts',
    tables: ['site_usage_daily'],
    reason: "Hourly hosting-plan check: this month's totals for every site at once, compared with each site's plan.",
  },
  {
    file: 'server/scheduled/demo-reset.ts',
    tables: ['*'],
    reason: 'Wipes and reseeds the whole database — only ever runs on the public demo deployment (isDemoMode()).',
  },
]

export const SITE_SCOPED_TABLES: ReadonlySet<string> = new Set(
  Object.values(schema)
    .filter((t): t is SQLiteTable => is(t, SQLiteTable))
    .filter(t => Object.values(getTableColumns(t)).some(c => c.name === 'site_id'))
    .map(t => getTableName(t)),
)

export interface Violation {
  caller: string
  tables: string[]
  sql: string
  /** Set when the statement binds more parameters than D1 allows. */
  params?: number
}

/**
 * D1 rejects a statement with more than 100 bound parameters; the libSQL driver the tests
 * use allows 32,766, so a long `inArray()` list passes every test and fails in production.
 * The guard fails those too (split the list with `chunk(list, IN_LIST_CHUNK)` or use a subquery).
 */
export const D1_MAX_BOUND_PARAMS = 100

const violations: Violation[] = []
let checked = 0

/** How many server statements the guard has seen — lets its own test prove it's wired in. */
export function statementsChecked(): number {
  return checked
}

export function takeViolations(): Violation[] {
  return violations.splice(0)
}

const TABLE_REF = /\b(?:from|join|update|into)\s+[`"]?(\w+)[`"]?/gi
// `site_id = ?`, `"t"."site_id" in (...)`, `site_id is ...`, or `... = "t"."site_id"`.
const SITE_FILTER = /site_id[`"]?\s*(?:=|\bin\b|\bis\b)|=\s*(?:[`"]?\w+[`"]?\.)?[`"]?site_id\b/i

export function referencedSiteTables(sql: string): string[] {
  const found = new Set<string>()
  for (const m of sql.matchAll(TABLE_REF)) {
    const name = m[1]!.toLowerCase()
    if (SITE_SCOPED_TABLES.has(name)) found.add(name)
  }
  return [...found]
}

/** Returns the unfiltered site-scoped tables in `sql` that no allowlist entry covers, or [] if it's fine. */
export function checkStatement(sql: string, caller: string): string[] {
  const trimmed = sql.trimStart().toLowerCase()
  if (trimmed.startsWith('insert') || trimmed.startsWith('pragma') || trimmed.startsWith('create')) return []
  if (SITE_FILTER.test(sql)) return []
  const tables = referencedSiteTables(sql)
  if (tables.length === 0) return []
  const callerFile = caller.replace(/:\d+(?::\d+)?$/, '')
  const uncovered = tables.filter(t => !ALLOWLIST.some(e =>
    (e.file === undefined || e.file === callerFile)
    && (e.match === undefined || e.match.test(sql))
    && (e.tables.includes('*') || e.tables.includes(t))))
  return uncovered
}

export function recordStatement(sql: string, caller: string, params: readonly unknown[] = []): void {
  checked++
  const tables = checkStatement(sql, caller)
  if (tables.length) violations.push({ caller, tables, sql })
  if (params.length > D1_MAX_BOUND_PARAMS) violations.push({ caller, tables: [], sql, params: params.length })
}

const SERVER_FRAME = /[\\/]apps[\\/]nuxflow[\\/](server[\\/][^:)]+):(\d+)/

/**
 * The `server/...:line` frame that asked for the database, or null when the caller is
 * test code. Called synchronously from getCurrentTestDb(), while the stack still shows it.
 */
export function serverCaller(): string | null {
  const prev = Error.stackTraceLimit
  Error.stackTraceLimit = 30
  const stack = new Error('tenant-query-guard caller').stack ?? ''
  Error.stackTraceLimit = prev
  for (const line of stack.split('\n')) {
    const m = SERVER_FRAME.exec(line)
    if (m) return `${m[1]!.replace(/\\/g, '/')}:${m[2]}`
  }
  return null
}

export function formatViolations(all: Violation[]): string {
  const list = [...new Map(all.map(v => [`${v.caller} ${v.params ?? ''} ${v.sql}`, v])).values()]
  const tenant = list.filter(v => v.params === undefined)
  const oversized = list.filter(v => v.params !== undefined)
  const out: string[] = []
  if (tenant.length) {
    out.push(
      `Tenant query guard: ${tenant.length} statement(s) touch a site-scoped table without filtering by site_id.`,
      'Add a site_id condition, or — if the query is cross-site on purpose — an ALLOWLIST entry with a reason',
      'in tests/helpers/tenant-query-guard.ts.',
      ...tenant.map(v => `  • ${v.caller} — no site_id filter on ${v.tables.join(', ')}\n      ${v.sql.slice(0, 300)}`),
    )
  }
  if (oversized.length) {
    out.push(
      `D1 parameter limit: ${oversized.length} statement(s) bind more than ${D1_MAX_BOUND_PARAMS} parameters, which real D1 rejects.`,
      'Split the list with chunk(list, IN_LIST_CHUNK) (server/utils/db-helpers.ts) or use a subquery.',
      ...oversized.map(v => `  • ${v.caller} — ${v.params} parameters\n      ${v.sql.slice(0, 300)}`),
    )
  }
  return out.join('\n')
}
