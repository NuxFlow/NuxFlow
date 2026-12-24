import { sqliteTable, text, integer, index, uniqueIndex, customType } from 'drizzle-orm/sqlite-core'
import { relations, sql } from 'drizzle-orm'
import { sites } from './sites'
import { ASSIGNABLE_ROLES, ROLES } from '../roles'

// D1 does not accept JavaScript Date objects as bind parameters — only strings,
// numbers, booleans, null, and ArrayBuffer. Better Auth's drizzle adapter passes
// Date objects for all timestamp fields, so we use a custom column type that
// converts Date → ISO string transparently on insert/update while keeping the
// stored column as plain TEXT. Existing code that passes strings is unaffected.
const dateText = customType<{ data: string; driverData: string }>({
  dataType() { return 'text' },
  toDriver(value: string): string {
    const v = value as unknown
    if (v == null) return null as unknown as string
    return v instanceof Date ? (v as Date).toISOString() : String(v)
  },
})

// Target of ON DELETE CASCADE from sessions, accounts, user_site_roles, api_keys,
// passkeys, audit_logs, notifications, subscriptions, oauth_connections/oauth_tokens and
// oauth_requests (all keyed on userId, OAuth via its connection), plus ON
// DELETE SET NULL from content_items/content_revisions/comments (authorId),
// media/video_assets (uploadedBy), and form_submissions (userId) — same DROP-TABLE-
// triggers-FK-actions landmine documented in full on `sites` in sites.ts. A future
// table-rebuild migration on `users` would silently mass-delete or null out all of the
// above, for every user, with no error. Verify against a real D1 deploy first, or
// hand-write the migration to avoid drizzle-kit's rebuild strategy.
// Better Auth core tables
export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  phone: text('phone'),
  // Public profile, shown with the posts a person writes (author box). Edited on /account.
  bio: text('bio'),
  // Two-step sign-in (Better Auth's twoFactor plugin): on once a code from the authenticator
  // app has been confirmed. Plain ADD COLUMN — never a rebuild of this table (see above).
  twoFactorEnabled: integer('two_factor_enabled', { mode: 'boolean' }).default(false),
  website: text('website'),
  banned: integer('banned', { mode: 'boolean' }).notNull().default(false),
  banReason: text('ban_reason'),
  bannedAt: text('banned_at'),
  createdAt: dateText('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: dateText('updated_at').notNull().default(sql`(datetime('now'))`),
})

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  token: text('token').notNull().unique(),
  expiresAt: dateText('expires_at').notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: dateText('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: dateText('updated_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_sessions_user').on(t.userId),
  index('idx_sessions_expires').on(t.expiresAt),
])

export const accounts = sqliteTable('accounts', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  // Better Auth 1.7+ scopes account identity by (issuer, accountId) rather than
  // (providerId, accountId) alone. Built-in OAuth providers with no OIDC issuer of their
  // own (google, github) get the synthetic `local:oauth:<providerId>` issuer;
  // email/password accounts get `local:credential`.
  issuer: text('issuer').notNull().default(''),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: dateText('access_token_expires_at'),
  refreshTokenExpiresAt: dateText('refresh_token_expires_at'),
  scope: text('scope'),
  password: text('password'),
  createdAt: dateText('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: dateText('updated_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_accounts_user').on(t.userId),
  index('idx_accounts_provider').on(t.providerId, t.accountId),
  uniqueIndex('idx_accounts_issuer_account_id').on(t.issuer, t.accountId),
])

export const verifications = sqliteTable('verifications', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: dateText('expires_at').notNull(),
  createdAt: dateText('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: dateText('updated_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_verifications_identifier').on(t.identifier),
  index('idx_verifications_expires').on(t.expiresAt),
])

// Per-site user roles
export const userSiteRoles = sqliteTable('user_site_roles', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  role: text('role', { enum: ROLES }).notNull().default('viewer'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  // When they last used this site signed in (ISO, at most one write a day per isolate —
  // server/utils/site-activity.ts). Admin → Users' "Last active", and how it tells an
  // accepted member from an invitation nobody used. Per-person activity: not in backups.
  lastSeenAt: text('last_seen_at'),
}, (t) => [
  // Unique, not just indexed: without this, two concurrent invites for the same
  // not-yet-member (email, site) pair (a double-click, or two admins inviting
  // simultaneously) could both pass a "not already a member" SELECT check and both
  // insert, producing duplicate role rows with nothing at the DB level to stop it.
  // requireAuth()/requireRole()/hasSuperAdminRole() all resolve role via .findFirst()
  // with no ORDER BY, so which duplicate "won" for permission checks was nondeterministic.
  uniqueIndex('idx_user_site_roles_user_site').on(t.userId, t.siteId),
  index('idx_user_site_roles_site').on(t.siteId),
])

// A role waiting on proof of mailbox ownership. Created when an admin invites (or a
// backup restore names) an email whose existing account is *unclaimed* — never verified
// and never granted a staff role anywhere (see isUnclaimedAccount in
// server/utils/user-provisioning.ts), i.e. possibly pre-registered by someone else to
// catch the invite. The role row is only written once the mailbox owner completes the
// emailed set-password link (onPasswordReset in server/utils/better-auth.ts). Nothing
// about the existing account changes until then, so one tenant inviting an address can't
// lock its owner out of the account they already use on other sites.
export const siteInvitations = sqliteTable('site_invitations', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: text('role', { enum: ASSIGNABLE_ROLES }).notNull(),
  invitedBy: text('invited_by').references(() => users.id, { onDelete: 'set null' }),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex('idx_site_invitations_site_user').on(t.siteId, t.userId),
  index('idx_site_invitations_user').on(t.userId),
  index('idx_site_invitations_expires').on(t.expiresAt),
])

// ── Tenant-domain sign-in ────────────────────────────────────────────────────────────
// Passwords, passkeys and every account-wide action live only on the dedicated accounts
// origin (NUXT_PUBLIC_ACCOUNTS_URL), where no tenant's code ever runs — its Better Auth
// session is a row in `sessions`. A site's own domain instead gets a *site session*: a
// login valid for that one site only, issued through a one-time code after signing in on
// the accounts origin (server/utils/site-auth.ts). A tenant admin's custom script on
// their own domain can therefore only ever act as the visitor on that same site — never
// on another site, and never on the account itself.
//
// `parentSessionId` ties each site session to the accounts-origin session that created
// it: signing out there, a password reset, or account deletion removes the parent row
// and cascades here, ending every site login at once. That makes `sessions` a cascade
// target — a table-rebuild migration on it would log everyone out of every site (no data
// loss, but see the landmine note on `users` above before rebuilding it anyway).
export const siteSessions = sqliteTable('site_sessions', {
  id: text('id').primaryKey(),
  // SHA-256 of the cookie value — the raw token is never stored.
  tokenHash: text('token_hash').notNull().unique(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  parentSessionId: text('parent_session_id').notNull().references(() => sessions.id, { onDelete: 'cascade' }),
  impersonatedBy: text('impersonated_by'),
  expiresAt: text('expires_at').notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_site_sessions_user').on(t.userId),
  index('idx_site_sessions_parent').on(t.parentSessionId),
  index('idx_site_sessions_expires').on(t.expiresAt),
])

// Single-use, ~60-second codes handed from the accounts origin back to a site's own
// domain (like an OAuth authorization code) and exchanged there, server-side, for a
// site session. Stored hashed; deleted on use.
export const siteAuthCodes = sqliteTable('site_auth_codes', {
  codeHash: text('code_hash').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  // No FK: on a hosting platform with member pools the site can live in a pool's own D1
  // (apps/nuxflow/server/utils/pool-sign-in.ts), not in this database. Codes live 60 s.
  siteId: text('site_id').notNull(),
  parentSessionId: text('parent_session_id').notNull().references(() => sessions.id, { onDelete: 'cascade' }),
  impersonatedBy: text('impersonated_by'),
  redirectUri: text('redirect_uri').notNull(),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_site_auth_codes_expires').on(t.expiresAt),
])

export const apiKeys = sqliteTable('api_keys', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  keyHash: text('key_hash').notNull().unique(),
  scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull().default([]),
  lastUsedAt: text('last_used_at'),
  expiresAt: text('expires_at'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_api_keys_site').on(t.siteId),
])

// ── Connected apps (OAuth for MCP, plan MYSTUFF/plan/26-mcp-oauth.md) ────────────────
// Each site is its own OAuth server for AI apps (server/utils/oauth/). A connection is one
// person allowing one app (identified by its client metadata URL) on one site; its tokens
// are stored as SHA-256 hashes like API keys. Tenant tables: moved with the site, never in
// the per-site backup (people reconnect), wiped in the demo.

export const oauthConnections = sqliteTable('oauth_connections', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** The app's client metadata document URL (CIMD). */
  clientId: text('client_id').notNull(),
  clientName: text('client_name').notNull(),
  clientHost: text('client_host').notNull(),
  scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull().default([]),
  lastUsedAt: text('last_used_at'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex('idx_oauth_connections_unique').on(t.siteId, t.userId, t.clientId),
])

export const oauthTokens = sqliteTable('oauth_tokens', {
  tokenHash: text('token_hash').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  connectionId: text('connection_id').notNull().references(() => oauthConnections.id, { onDelete: 'cascade' }),
  kind: text('kind', { enum: ['access', 'refresh'] }).notNull(),
  expiresAt: text('expires_at').notNull(),
  /** A refresh token once swapped for a new one; using it again means it was copied. */
  usedAt: text('used_at'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_oauth_tokens_connection').on(t.connectionId),
  index('idx_oauth_tokens_expires').on(t.expiresAt),
])

/** An authorization in progress: from the app's request to the code it swaps for tokens (minutes). */
export const oauthRequests = sqliteTable('oauth_requests', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  /** This site's origin as the app reached it: the issuer, and the resource is <issuer>/api/v1/mcp. */
  issuer: text('issuer').notNull(),
  clientId: text('client_id').notNull(),
  clientName: text('client_name').notNull(),
  clientHost: text('client_host').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  state: text('state'),
  codeChallenge: text('code_challenge').notNull(),
  scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull().default([]),
  /** SHA-256 of the browser-binding cookie set when the request started. */
  nonceHash: text('nonce_hash').notNull(),
  approvedBy: text('approved_by').references(() => users.id, { onDelete: 'cascade' }),
  approvedScopes: text('approved_scopes', { mode: 'json' }).$type<string[]>(),
  codeHash: text('code_hash').unique(),
  codeExpiresAt: text('code_expires_at'),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_oauth_requests_expires').on(t.expiresAt),
])

// Physical table name is singular ('passkey'), unlike every other table here — this is
// required by the better-auth passkey plugin's own expected table name, not an oversight.
export const passkeys = sqliteTable('passkey', {
  id: text('id').primaryKey(),
  name: text('name'),
  publicKey: text('public_key').notNull(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  credentialID: text('credential_id').notNull(),
  counter: integer('counter').notNull(),
  deviceType: text('device_type').notNull(),
  backedUp: integer('backed_up', { mode: 'boolean' }).notNull(),
  transports: text('transports'),
  aaguid: text('aaguid'),
  createdAt: dateText('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_passkeys_user').on(t.userId),
  index('idx_passkeys_credential').on(t.credentialID),
])

// Two-step sign-in secrets (Better Auth's twoFactor plugin model): the TOTP secret and the
// hashed/encrypted backup codes, one row per user. Deleted with the account.
export const twoFactors = sqliteTable('two_factor', {
  id: text('id').primaryKey(),
  secret: text('secret').notNull(),
  backupCodes: text('backup_codes').notNull(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  verified: integer('verified', { mode: 'boolean' }).default(true),
  failedVerificationCount: integer('failed_verification_count').default(0),
  lockedUntil: dateText('locked_until'),
}, (t) => [
  index('idx_two_factor_user').on(t.userId),
])

export const usersRelations = relations(users, ({ many }) => ({
  accounts: many(accounts),
  sessions: many(sessions),
  siteRoles: many(userSiteRoles),
  passkeys: many(passkeys),
}))

export const apiKeysRelations = relations(apiKeys, ({ one }) => ({
  user: one(users, { fields: [apiKeys.userId], references: [users.id] }),
}))

export const userSiteRolesRelations = relations(userSiteRoles, ({ one }) => ({
  user: one(users, { fields: [userSiteRoles.userId], references: [users.id] }),
  site: one(sites, { fields: [userSiteRoles.siteId], references: [sites.id] }),
}))

export const siteInvitationsRelations = relations(siteInvitations, ({ one }) => ({
  user: one(users, { fields: [siteInvitations.userId], references: [users.id] }),
  site: one(sites, { fields: [siteInvitations.siteId], references: [sites.id] }),
}))

export const accountsRelations = relations(accounts, ({ one }) => ({
  user: one(users, { fields: [accounts.userId], references: [users.id] }),
}))

export const sessionsRelations = relations(sessions, ({ one }) => ({
  users: one(users, { fields: [sessions.userId], references: [users.id] }),
}))

export const passkeysRelations = relations(passkeys, ({ one }) => ({
  user: one(users, { fields: [passkeys.userId], references: [users.id] }),
}))
