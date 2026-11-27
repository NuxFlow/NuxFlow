import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { sql } from 'drizzle-orm'
import { sites } from './sites'
import { users } from './users'

/**
 * An address this site receives mail at — `contact@`, `leads@`, or an author's secret
 * post-by-email address. Addresses are NuxFlow's own namespace, not something provisioned
 * in Cloudflare per address: the domain has one catch-all Email Routing rule pointing at
 * this Worker, and `server/utils/inbound-email.ts` resolves the recipient against this
 * table. Creating or deleting a mailbox therefore needs no Cloudflare API call.
 *
 * `localPart` is stored lowercase and matched after stripping any `+tag` sub-address. The
 * same row answers on both the site's own domain (`contact@site.com`) and, when the
 * operator configured a platform inbound domain, on `<handle>+contact@in.platform.com`
 * (see `email.inbound_handle` in inbound-email.ts) — tenants whose domain isn't a zone in
 * this Cloudflare account forward their mail there.
 */
export const mailboxes = sqliteTable('mailboxes', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  localPart: text('local_part').notNull(),
  name: text('name').notNull(),
  // 'inbox' → messages land in Admin → Inbox. 'post' → email-to-draft: the message
  // becomes a draft content item owned by `userId` (see inbound-email.ts).
  kind: text('kind', { enum: ['inbox', 'post'] }).notNull().default('inbox'),
  userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
  // Optional copy to an external mailbox via message.forward(). Cloudflare only forwards
  // to *verified* destination addresses (account-level, dashboard or
  // `wrangler email routing addresses create`), so an unverified value fails silently at
  // Cloudflare's end — the UI says so next to the field.
  forwardTo: text('forward_to'),
  notify: integer('notify', { mode: 'boolean' }).notNull().default(true),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex('uq_mailboxes_site_local').on(t.siteId, t.localPart),
])

export interface EmailAttachmentMeta {
  filename: string
  contentType: string
  size: number
  /** R2 key under `<siteId>/email/…`, or null when no bucket was bound at receive time. */
  key: string | null
  /** The Content-ID (no angle brackets) an inline image is referenced by as `cid:…` in the HTML. */
  contentId?: string | null
}

export interface EmailAuthResults {
  spf?: string
  dkim?: string
  dmarc?: string
  /** Signing domains (`header.d`) of every DKIM signature that passed. */
  dkimPassDomains?: string[]
}

/**
 * Both directions of an inbox conversation — inbound mail received via Email Routing and
 * the replies sent from Admin → Inbox — so a thread is one query on `threadId` (the id of
 * the thread's first message). Bodies are capped before insert (MAX_STORED_BODY_CHARS in
 * inbound-email.ts) to stay well clear of D1's 2 MB row limit; the untouched original
 * `.eml` lives in R2 at `rawKey`.
 *
 * `mailboxId` is a plain column, not an FK — deleting a mailbox keeps its history (the
 * delete route clears the column instead), and not declaring it avoids making `mailboxes`
 * a cascade target (see the rebuild-migration landmine in CLAUDE.md).
 */
export const emailMessages = sqliteTable('email_messages', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  mailboxId: text('mailbox_id'),
  threadId: text('thread_id').notNull(),
  direction: text('direction', { enum: ['inbound', 'outbound'] }).notNull(),
  messageId: text('message_id'),
  inReplyTo: text('in_reply_to'),
  references: text('references'),
  fromAddress: text('from_address').notNull(),
  fromName: text('from_name'),
  // The sender's Reply-To header (inbound only), where an Inbox reply goes instead of
  // From — mailing lists, contact forms and help desks set it. Null = reply to From.
  replyToAddress: text('reply_to_address'),
  // Everyone else an inbound message was addressed to (its To and Cc, minus this site's
  // own address and the sender), for Reply all. On a reply, who it was copied to.
  ccAddresses: text('cc_addresses', { mode: 'json' }).$type<string[]>(),
  toAddress: text('to_address').notNull(),
  subject: text('subject').notNull().default(''),
  snippet: text('snippet').notNull().default(''),
  textBody: text('text_body'),
  htmlBody: text('html_body'),
  attachments: text('attachments', { mode: 'json' }).$type<EmailAttachmentMeta[]>(),
  auth: text('auth', { mode: 'json' }).$type<EmailAuthResults>(),
  status: text('status', { enum: ['new', 'read', 'archived', 'spam'] }).notNull().default('new'),
  // AI triage label ('lead' | 'support' | 'other') and one-line summary — both optional,
  // filled in the background after receipt when an AI provider is configured.
  category: text('category'),
  aiSummary: text('ai_summary'),
  rawKey: text('raw_key'),
  size: integer('size').notNull().default(0),
  // Bytes this message keeps in R2 (raw .eml + stored attachments) — counted towards the
  // site's storage limit alongside the media library (hosting-plans.ts).
  storedBytes: integer('stored_bytes').notNull().default(0),
  sentByUserId: text('sent_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  // Team member responsible for this message/conversation, plus internal staff notes.
  assignedToUserId: text('assigned_to_user_id').references(() => users.id, { onDelete: 'set null' }),
  notes: text('notes'),
  // Set when a post-by-email message was turned into a draft.
  contentItemId: text('content_item_id'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_email_messages_site_status').on(t.siteId, t.status, t.createdAt),
  index('idx_email_messages_thread').on(t.siteId, t.threadId),
  index('idx_email_messages_message_id').on(t.siteId, t.messageId),
  index('idx_email_messages_spam_created').on(t.createdAt).where(sql`${t.status} = 'spam'`),
])

/**
 * One row per outbound email attempt, from every sender in the app (auth, invites,
 * notifications, inbox replies). Cloudflare's sending quota is per *account*, shared by
 * every site on this deployment, so this is how an operator sees which site is using it
 * and which sends are failing (suppressed recipients, unverified sender domain). Pruned
 * by prune-old-data after EMAIL_LOG_RETENTION_DAYS.
 */
export const emailLog = sqliteTable('email_log', {
  id: text('id').primaryKey(),
  siteId: text('site_id').references(() => sites.id, { onDelete: 'cascade' }),
  toAddress: text('to_address').notNull(),
  subject: text('subject').notNull(),
  category: text('category').notNull().default('general'),
  provider: text('provider').notNull(),
  status: text('status', { enum: ['sent', 'failed'] }).notNull(),
  error: text('error'),
  providerMessageId: text('provider_message_id'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_email_log_site_created').on(t.siteId, t.createdAt),
  index('idx_email_log_created').on(t.createdAt),
])

/**
 * The site's mailing list — addresses collected by the signup popup and the Signup box
 * Canvas block (server/utils/mailing-list.ts). One row per (site, email): signing up again
 * updates the row rather than adding a second one.
 *
 * `pending` = waiting for the double opt-in confirmation link to be clicked; `subscribed` =
 * confirmed (or single opt-in); `unsubscribed` = kept so a re-import or sync never quietly
 * re-adds someone who left. The confirm and unsubscribe links are HMACs of the row id, so no
 * token is stored. `consentText` is the wording the visitor agreed to, kept as the record of
 * consent GDPR asks for.
 *
 * Mail to this list is never sent through Cloudflare's binding (transactional only under its
 * terms) — only through the site's own third-party provider.
 */
export const mailingListSubscribers = sqliteTable('mailing_list_subscribers', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  name: text('name'),
  status: text('status', { enum: ['pending', 'subscribed', 'unsubscribed'] }).notNull().default('pending'),
  // 'popup' | 'block' | 'import' — where the address came from.
  source: text('source').notNull().default('popup'),
  sourcePath: text('source_path'),
  consentText: text('consent_text'),
  ipAddress: text('ip_address'),
  confirmSentAt: text('confirm_sent_at'),
  confirmedAt: text('confirmed_at'),
  unsubscribedAt: text('unsubscribed_at'),
  // Last sync to the site's Brevo contact list, if one is set up.
  syncedAt: text('synced_at'),
  syncError: text('sync_error'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex('uq_mailing_list_site_email').on(t.siteId, t.email),
  index('idx_mailing_list_site_status').on(t.siteId, t.status, t.createdAt),
])
