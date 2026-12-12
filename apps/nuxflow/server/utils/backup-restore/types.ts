// ── Backup format types, validation, and restore option/result shapes ─────────
// Split out of backup.ts: this file owns everything that describes the *shape* of a
// backup — the exported NuxFlowBackup interface tree, its runtime Zod validation, and
// the small pure helpers (parseBackupJson, rewriteImageUrls) that operate purely on that
// shape with no DB access. RestoreOptions/RestoreResult live here too even though they're
// restore-specific (not export-specific) because every file under backup-restore/ needs
// them, and this is the one file every one of those already depends on transitively via
// the backup schema types — see backup.ts for the orchestrator that wires them together.

import { ASSIGNABLE_ROLES } from '@nuxflow/db/roles'
import { z } from 'zod'
import type { SettingGroupId } from '../../../shared/lib/setting-groups'
import { CHAT_DOCUMENT_LIMITS } from '../../../shared/lib/chatbot'

// ── Backup format types ───────────────────────────────────────────────────────

export interface BackupContentType {
  slug: string
  name: string
  singularName: string
  icon: string | null
  isBuiltIn: boolean
  hasRevisions: boolean
  hasComments: boolean
  /** Custom fields (Admin → Content types). Absent in older backups. */
  fields?: unknown[]
}

export interface BackupContentItem {
  typeSlug: string
  slug: string
  title: string
  status: string
  visibility: string
  content: unknown
  excerpt: string | null
  seoTitle: string | null
  seoDescription: string | null
  ogImage: string | null
  publishedAt: string | null
  settings: Record<string, unknown> | null
  termSlugs: string[] // "{taxonomySlug}/{termSlug}"
  locale: string | null
  sourceItemSlug: string | null
  // Per-page SEO and event fields. Optional so backups made before they were exported
  // still validate and restore (the fields are just left at their defaults).
  canonicalUrl?: string | null
  metaRobots?: string | null
  focusKeyword?: string | null
  allowComments?: boolean | null
  eventStartAt?: string | null
  eventEndAt?: string | null
  eventAllDay?: boolean | null
  eventLocation?: string | null
  eventUrl?: string | null
  eventRsvpEnabled?: boolean | null
  eventRsvpCapacity?: number | null
  eventRsvpClosesAt?: string | null
  eventRsvpCloseHours?: number | null
  eventReminderHours?: number | null
  eventSecondReminderHours?: number | null
  eventStatus?: 'scheduled' | 'postponed' | 'cancelled' | null
  eventRecurrence?: { freq: 'daily' | 'weekly' | 'monthly'; interval: number; weekdays?: number[]; until?: string | null; skip?: string[]; overrides?: Record<string, BackupDateChange> } | null
  eventPrice?: number | null
  eventCurrency?: string | null
  eventCancelHours?: number | null
  eventPassesAllowed?: boolean | null
  eventPassCredits?: number | null
  /** Values of the type's custom fields. Absent in older backups. */
  fields?: Record<string, string | number | boolean | string[] | { id: string; title: string; path: string } | Array<Record<string, string | number>>> | null
  /**
   * Links to other records, by a name that survives a restore (ids don't: every restored
   * row gets a new one). `settings` still holds the original ids; restore swaps them.
   * Absent in older backups, which then keep `settings` exactly as it was.
   */
  intakeFormSlug?: string | null
  accessTierName?: string | null
  /** The event's teacher and room, by name (Admin → Teachers and rooms). */
  eventTeacherName?: string | null
  eventRoomName?: string | null
  /** A shop product's options and variants (Admin → Shop). Absent for anything else. */
  product?: BackupProduct | null
  /** A holiday let's followed calendars and own blocked nights. Absent for anything else. */
  availability?: BackupAvailability | null
  /**
   * The author's email (the id means nothing on another site). Restore gives the item to
   * the team member with that email, else to whoever runs the restore. Absent in older backups.
   */
  authorEmail?: string | null
  /** When a scheduled item publishes (ISO 8601). Absent in older backups. */
  scheduledAt?: string | null
  /** When a published item is taken down (ISO 8601). Absent in older backups. */
  unpublishAt?: string | null
  /** When the item was first created. Absent in older backups. */
  createdAt?: string | null
}

/**
 * A comment on a content item (Admin → Comments). Approved and waiting ones travel; spam and
 * trash don't, and neither do IP addresses or browser details (never stored anyway).
 */
export interface BackupComment {
  /** The item it belongs to, by slug. */
  itemSlug: string
  /** The original id — only to link replies (`parentKey`), never reused as an id. */
  key: string
  parentKey: string | null
  /** A signed-in commenter's account email; restore links it to their account if they're on the site. */
  authorEmail: string | null
  /** Shown name: the guest's, or the account's at export time. */
  name: string | null
  guestEmail: string | null
  body: string
  status: 'pending' | 'approved'
  createdAt: string
}

/** An inbox address (Admin → Inbox → Addresses). Post-by-email addresses are personal and stay out. */
export interface BackupMailbox {
  localPart: string
  name: string
  forwardTo: string | null
  notify: boolean
  enabled: boolean
}

export interface BackupProductVariant {
  /** The original id — a label for the zip path only, never reused as an id. */
  id: string
  sku: string | null
  options: string[]
  priceMinor: number
  compareAtMinor: number | null
  stock: number | null
  weightGrams: number | null
  kind: 'physical' | 'digital'
  imageUrl: string | null
  isActive: boolean
  /** A download's file. `fileZipPath` is where it is in the .zip; null = not bundled. */
  fileName: string | null
  fileSize: number | null
  fileZipPath: string | null
}

export interface BackupProduct {
  optionNames: string[]
  images: { url: string; alt?: string }[]
  variants: BackupProductVariant[]
}

export interface BackupAvailability {
  /** Calendars followed (Airbnb, Booking.com…). Their nights come back with the next sync. */
  feeds: { url: string; label: string }[]
  /** Nights blocked by hand. Dates are YYYY-MM-DD; `end` is the day guests leave. */
  blocks: { start: string; end: string; note: string }[]
}

/** A block of classes a site sells (Admin → Class passes). Holdings — what people bought — never travel. */
/** One changed date of a series; its teacher and room travel by name, like the series'. */
export interface BackupDateChange {
  startTime?: string
  endTime?: string
  location?: string | null
  teacherId?: string | null
  roomId?: string | null
  teacherName?: string | null
  roomName?: string | null
}

/** A teacher or room (Admin → Teachers and rooms), matched by kind + name on restore. */
export interface BackupEventResource {
  kind: 'teacher' | 'room'
  name: string
  description: string | null
  imageUrl: string | null
  capacity: number | null
  sortOrder: number
  isActive: boolean
}

export interface BackupClassPass {
  name: string
  description: string | null
  credits: number
  price: number
  currency: string
  validDays: number | null
  isActive: boolean
  /** Optional: absent in older backups. */
  introOnly?: boolean
  /** `taxonomy/term` paths the pass is for; empty or absent: any class. */
  allowedTerms?: string[]
}

/** A chatbot knowledge entry (Admin → Chatbot → Knowledge). Conversations never travel. */
export interface BackupChatKnowledge {
  kind: 'faq' | 'text' | 'document'
  title: string
  body: string
  enabled: boolean
  /** A document's original file name and size (the file itself was never kept). */
  fileName?: string | null
  fileSize?: number | null
}

/** A redirect rule (Admin → SEO → Redirects). Paths are site-relative, so they carry over to any domain. */
export interface BackupRedirect {
  from: string
  to: string
  statusCode: number
}

export interface BackupTerm {
  slug: string
  name: string
  description: string | null
  parentSlug: string | null
  // Optional so backups made before these existed still validate and restore.
  sortOrder?: number
  seoTitle?: string | null
  seoDescription?: string | null
  ogImage?: string | null
}

export interface BackupTaxonomy {
  slug: string
  name: string
  isHierarchical: boolean
  terms: BackupTerm[]
  // Optional so older backups still validate; absent = left as the target site has it.
  description?: string | null
  noindex?: boolean
  /** Content type slugs the taxonomy applies to ([] = every type). */
  contentTypes?: string[]
}

export interface BackupMenu {
  name: string
  location: string | null
  /** The language it's for (null = the site's own). Absent in older backups. */
  locale?: string | null
  items: unknown[]
}

export interface BackupForm {
  slug: string
  name: string
  fields: unknown[]
  notifications: unknown
  redirectUrl: string | null
  status: string
}

export interface BackupMediaItem {
  id: string
  originalName: string
  mimeType: string
  size: number
  width: number | null
  height: number | null
  altText: string | null
  caption: string | null
  url: string
  zipPath: string | null  // relative path inside the backup zip; null = not bundled
  /** Camera details (EXIF) and the focal point. Absent in older backups. */
  metadata?: Record<string, unknown> | null
  focalX?: number | null
  focalY?: number | null
  /** Folder names from the top of the library down ([] or absent = not in a folder). */
  folderPath?: string[] | null
}

// Theme CSS and the customizer's generated CSS live only in KV (see cf-env.ts /
// putThemeCSS) — never mirrored to D1 — so a D1-only backup can restore every page but
// not a site's actual look. `css`/`demo` are the raw KV payloads, captured here so the
// backup is self-contained even if the KV namespace is later lost or wiped.
export interface BackupTheme {
  packageName: string
  name: string
  version: string
  isActive: boolean
  hasCss: boolean
  settings: Record<string, unknown> | null
  css: string | null
  demo: string | null
}

// `pluginId` mirrors dynamicPlugins.id, which (unlike every other table here) is the
// publisher-assigned manifest id, not a generated ulid — it's both the KV key segment
// and the primary key, so it's the natural restore-matching key. serverCode/clientBundle
// are the raw KV code payloads; signature/checksums travel alongside them so a restore
// can re-verify them exactly as the install endpoint does, rather than trusting a
// user-editable backup.json to carry unmodified code.
export interface BackupDynamicPlugin {
  pluginId: string
  name: string
  version: string
  description: string
  isActive: boolean
  hasServer: boolean
  hasClient: boolean
  serverChecksum: string | null
  clientChecksum: string | null
  // Plain block field-schema metadata (never executed) — carried through as the D1
  // row's own parsed value, not re-derived from raw text. definitionsChecksum is the
  // *original* checksum recorded at install time (needed to reproduce a valid
  // signature on restore); restore deliberately does not re-verify it against
  // blockDefinitions' content the way server/clientChecksum are re-verified against
  // their code, since only the parsed value survives into the backup, not the exact
  // original bytes the checksum was computed over — see the restore-path comment.
  // Low severity either way: this data is never executed, only rendered as inert
  // settings-panel text, so at worst a tampered backup.json shows misleading field
  // labels, not code execution.
  blockDefinitions: Record<string, unknown>[] | null
  definitionsChecksum: string | null
  publisherPublicKey: string
  signature: string
  serverCode: string | null
  clientBundle: string | null
  // Optional so older backups still restore. `capabilities` is the raw signed JSON text
  // (re-verified against its checksum and the signature on restore). Settings carry only
  // non-secret values — secrets are encrypted under this deployment's key and are left for
  // an admin to enter again. Storage is the plugin's own key-value data (unexpired rows).
  // Permissions are never restored as granted: a restored plugin is inactive, and an admin
  // approves its permissions when enabling it.
  capabilities?: string | null
  capabilitiesChecksum?: string | null
  settings?: Record<string, unknown> | null
  storage?: { key: string; value: string; expiresAt: string | null }[]
}

// Email is the restore-matching key (accounts are global, not per-site — see
// user-provisioning.ts). Never includes 'super_admin': granting that is a deliberately
// separate, more-guarded flow (POST/DELETE /api/v1/users/:id/super-admin), and a backup
// file being user-editable before upload means it must never be a path to smuggling
// super-admin access onto a different site by re-uploading it there.
export interface BackupUserRole {
  email: string
  name: string
  role: 'admin' | 'editor' | 'author' | 'viewer' | 'member'
}

// Configuration only — deliberately does NOT include `subscriptions`. A subscription row
// copied onto a different deployment would look migrated but silently desync from
// reality: the payment provider's webhook is still configured to call the *original*
// deployment, so a cancellation/renewal on the new one would never be recorded. Moving a
// site with paying subscribers to a new deployment needs the operator to also repoint
// that webhook — no backup format can automate that part.
export interface BackupMembershipTier {
  name: string
  description: string | null
  price: number
  currency: string
  interval: 'month' | 'year' | 'one_time'
  features: string[]
  stripeProductId: string | null
  stripePriceId: string | null
  lsProductId: string | null
  lsVariantId: string | null
  paddleProductId: string | null
  isActive: boolean
}

export interface NuxFlowBackup {
  version: '1'
  exportedAt: string
  site: {
    name: string
    locale: string
    timezone: string
  }
  settings: Record<string, unknown>
  contentTypes: BackupContentType[]
  content: BackupContentItem[]
  taxonomies: BackupTaxonomy[]
  menus: BackupMenu[]
  forms: BackupForm[]
  media: BackupMediaItem[]
  themes: BackupTheme[]
  plugins: BackupDynamicPlugin[]
  users: BackupUserRole[]
  membershipTiers: BackupMembershipTier[]
  /** Optional: absent from backups made before redirects were included. */
  redirects?: BackupRedirect[]
  /** Optional: absent from backups made before class passes were included. */
  classPasses?: BackupClassPass[]
  /** Optional: absent from backups made before teachers and rooms were included. */
  eventResources?: BackupEventResource[]
  /**
   * Whether the shop was switched on. `shop.enabled` is server-managed (turning it on checks
   * the plan), so it travels here rather than in `settings`. Absent in older backups.
   */
  shop?: { enabled: boolean }
  /** Optional: absent from backups made before the chatbot. Restored with the settings. */
  chatKnowledge?: BackupChatKnowledge[]
  /** Optional: absent in older backups. Restored with the content. */
  comments?: BackupComment[]
  /** Optional: absent in older backups. Restored with the settings. */
  mailboxes?: BackupMailbox[]
}

// ── Backup format runtime validation ──────────────────────────────────────────
// A backup.json is user-editable before upload (unzip, edit, rezip — or just upload a
// raw .json), so the restore path must never trust `JSON.parse(...) as NuxFlowBackup`
// the way a same-process value could be. This schema is the actual enforcement of the
// "never restores super_admin" guarantee documented on BackupUserRole: buildBackup()
// filtering it out of a *real* export means nothing to an attacker who skips buildBackup()
// entirely and crafts the JSON by hand. Restricting `role` to this enum makes any such
// payload fail validation before it ever reaches applyBackup(), rather than relying on
// the update/insert logic downstream to remember to check it.
// Single source of truth for "roles a backup restore is allowed to grant" — shared by
// the Zod schema below (rejects an untrusted upload outright) and by the users-restore
// loop in applyBackup() itself (a second, redundant check — applyBackup() is also called
// from demo-import.post.ts and directly from tests, neither of which necessarily goes
// through parseBackupJson(), so the loop must not rely solely on the upload-time schema).
export const RESTORABLE_ROLES = ASSIGNABLE_ROLES

export const MAX_BACKUP_USERS = 500

const backupUserRoleSchema = z.object({
  email: z.string().email(),
  name: z.string(),
  role: z.enum(RESTORABLE_ROLES),
})

const backupContentTypeSchema = z.object({
  slug: z.string(),
  name: z.string(),
  singularName: z.string(),
  icon: z.string().nullable(),
  isBuiltIn: z.boolean(),
  hasRevisions: z.boolean(),
  hasComments: z.boolean(),
  fields: z.array(z.unknown()).max(40).optional(),
})

const backupContentItemSchema = z.object({
  typeSlug: z.string(),
  slug: z.string(),
  title: z.string(),
  status: z.string(),
  visibility: z.string(),
  content: z.unknown(),
  excerpt: z.string().nullable(),
  seoTitle: z.string().nullable(),
  seoDescription: z.string().nullable(),
  ogImage: z.string().nullable(),
  publishedAt: z.string().nullable(),
  settings: z.record(z.string(), z.unknown()).nullable(),
  termSlugs: z.array(z.string()),
  locale: z.string().nullable(),
  sourceItemSlug: z.string().nullable(),
  canonicalUrl: z.string().max(2048).nullable().optional(),
  metaRobots: z.string().max(50).nullable().optional(),
  focusKeyword: z.string().max(200).nullable().optional(),
  allowComments: z.boolean().nullable().optional(),
  eventStartAt: z.string().nullable().optional(),
  eventEndAt: z.string().nullable().optional(),
  eventAllDay: z.boolean().nullable().optional(),
  eventLocation: z.string().max(500).nullable().optional(),
  eventUrl: z.string().max(2048).nullable().optional(),
  eventRsvpEnabled: z.boolean().nullable().optional(),
  eventRsvpCapacity: z.number().int().nullable().optional(),
  eventRsvpClosesAt: z.string().nullable().optional(),
  eventRsvpCloseHours: z.number().int().min(0).max(720).nullable().optional(),
  eventReminderHours: z.number().int().min(0).max(336).nullable().optional(),
  eventSecondReminderHours: z.number().int().min(0).max(336).nullable().optional(),
  eventStatus: z.enum(['scheduled', 'postponed', 'cancelled']).nullable().optional(),
  eventRecurrence: z.object({
    freq: z.enum(['daily', 'weekly', 'monthly']),
    interval: z.number().int().min(1).max(52),
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    until: z.string().nullable().optional(),
    skip: z.array(z.string()).max(500).optional(),
    overrides: z.record(z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.object({
      startTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
      endTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
      location: z.string().max(500).nullable().optional(),
      teacherName: z.string().max(200).nullable().optional(),
      roomName: z.string().max(200).nullable().optional(),
    })).optional(),
  }).nullable().optional(),
  eventPrice: z.number().nullable().optional(),
  eventCurrency: z.string().nullable().optional(),
  eventCancelHours: z.number().int().nullable().optional(),
  eventPassesAllowed: z.boolean().nullable().optional(),
  eventPassCredits: z.number().int().min(1).max(100).nullable().optional(),
  fields: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])).nullable().optional(),
  intakeFormSlug: z.string().max(200).nullable().optional(),
  accessTierName: z.string().max(200).nullable().optional(),
  eventTeacherName: z.string().max(200).nullable().optional(),
  eventRoomName: z.string().max(200).nullable().optional(),
  product: z.lazy(() => backupProductSchema).nullable().optional(),
  availability: z.lazy(() => backupAvailabilitySchema).nullable().optional(),
  authorEmail: z.string().max(254).nullable().optional(),
  scheduledAt: z.string().max(40).nullable().optional(),
  unpublishAt: z.string().max(40).nullable().optional(),
  createdAt: z.string().max(40).nullable().optional(),
})

/** At most this many comments are restored (a batch of inserts within D1's per-request query cap). */
export const MAX_BACKUP_COMMENTS = 5000

const backupCommentSchema = z.object({
  itemSlug: z.string().max(500),
  key: z.string().max(64),
  parentKey: z.string().max(64).nullable(),
  authorEmail: z.string().max(254).nullable(),
  name: z.string().max(200).nullable(),
  guestEmail: z.string().max(254).nullable(),
  body: z.string().min(1).max(10_000),
  status: z.enum(['pending', 'approved']),
  createdAt: z.string().max(40),
})

const backupMailboxSchema = z.object({
  localPart: z.string().trim().toLowerCase().min(1).max(64),
  name: z.string().trim().min(1).max(100),
  forwardTo: z.string().max(254).nullable(),
  notify: z.boolean(),
  enabled: z.boolean(),
})

// Bounds match the editor's own (products.ts productInputSchema, availability.ts).
const backupProductVariantSchema = z.object({
  id: z.string().max(64),
  sku: z.string().trim().max(64).nullable(),
  options: z.array(z.string().trim().min(1).max(60)).max(3),
  priceMinor: z.number().int().min(0).max(100_000_000),
  compareAtMinor: z.number().int().min(1).max(100_000_000).nullable(),
  stock: z.number().int().min(0).max(10_000_000).nullable(),
  weightGrams: z.number().int().min(0).max(1_000_000).nullable(),
  kind: z.enum(['physical', 'digital']),
  imageUrl: z.string().trim().max(2048).nullable(),
  isActive: z.boolean(),
  fileName: z.string().max(200).nullable(),
  fileSize: z.number().int().min(0).nullable(),
  fileZipPath: z.string().max(400).nullable(),
})

const backupProductSchema = z.object({
  optionNames: z.array(z.string().trim().min(1).max(60)).max(3),
  images: z.array(z.object({ url: z.string().trim().min(1).max(2048), alt: z.string().max(300).optional() })).max(30),
  variants: z.array(backupProductVariantSchema).min(1).max(100),
})

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
const backupAvailabilitySchema = z.object({
  feeds: z.array(z.object({ url: z.string().max(2048), label: z.string().max(60) })).max(10),
  blocks: z.array(z.object({ start: z.string().regex(ISO_DAY), end: z.string().regex(ISO_DAY), note: z.string().max(200) })).max(500),
})

const backupClassPassSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).nullable(),
  credits: z.number().int().min(1).max(1000),
  price: z.number().min(0).max(1_000_000),
  currency: z.string().regex(/^[a-z]{3}$/i),
  validDays: z.number().int().min(1).max(3650).nullable(),
  isActive: z.boolean(),
  introOnly: z.boolean().optional(),
  allowedTerms: z.array(z.string().max(400)).max(50).optional(),
})

const backupEventResourceSchema = z.object({
  kind: z.enum(['teacher', 'room']),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2000).nullable(),
  // Same rule as the admin route: https or a site path.
  imageUrl: z.string().max(2048).regex(/^(?:https:\/\/|\/)\S*$/).nullable(),
  capacity: z.number().int().min(1).max(100_000).nullable(),
  sortOrder: z.number().int().min(0).max(10_000),
  isActive: z.boolean(),
})

const backupChatKnowledgeSchema = z.object({
  kind: z.enum(['faq', 'text', 'document']),
  title: z.string().trim().min(1).max(300),
  body: z.string().trim().min(1).max(CHAT_DOCUMENT_LIMITS.chars),
  enabled: z.boolean(),
  fileName: z.string().max(255).nullable().optional(),
  fileSize: z.number().int().min(0).nullable().optional(),
}).refine(k => k.kind === 'document' || k.body.length <= CHAT_DOCUMENT_LIMITS.entryChars, 'Knowledge entry too long')

const backupRedirectSchema = z.object({
  from: z.string().max(2048),
  to: z.string().max(2048),
  statusCode: z.number().int(),
})

const backupTermSchema = z.object({
  slug: z.string().min(1).max(200),
  name: z.string(),
  description: z.string().nullable(),
  parentSlug: z.string().nullable(),
  sortOrder: z.number().int().optional(),
  seoTitle: z.string().max(200).nullable().optional(),
  seoDescription: z.string().max(500).nullable().optional(),
  ogImage: z.string().max(2048).nullable().optional(),
})

const backupTaxonomySchema = z.object({
  slug: z.string().min(1).max(100),
  name: z.string(),
  isHierarchical: z.boolean(),
  terms: z.array(backupTermSchema),
  description: z.string().max(500).nullable().optional(),
  noindex: z.boolean().optional(),
  contentTypes: z.array(z.string()).optional(),
})

const backupMenuSchema = z.object({
  name: z.string(),
  location: z.string().nullable(),
  locale: z.string().max(20).regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/).nullable().optional(),
  items: z.array(z.unknown()),
})

const backupFormSchema = z.object({
  slug: z.string(),
  name: z.string(),
  fields: z.array(z.unknown()),
  notifications: z.unknown(),
  redirectUrl: z.string().nullable(),
  status: z.string(),
})

const backupMediaItemSchema = z.object({
  id: z.string(),
  originalName: z.string(),
  mimeType: z.string(),
  size: z.number(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  altText: z.string().nullable(),
  caption: z.string().nullable(),
  url: z.string(),
  zipPath: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  focalX: z.number().int().min(0).max(100).nullable().optional(),
  focalY: z.number().int().min(0).max(100).nullable().optional(),
  folderPath: z.array(z.string().trim().min(1).max(200)).max(20).nullable().optional(),
})

const backupThemeSchema = z.object({
  packageName: z.string(),
  name: z.string(),
  version: z.string(),
  isActive: z.boolean(),
  hasCss: z.boolean(),
  settings: z.record(z.string(), z.unknown()).nullable(),
  css: z.string().nullable(),
  demo: z.string().nullable(),
})

const backupDynamicPluginSchema = z.object({
  pluginId: z.string(),
  name: z.string(),
  version: z.string(),
  description: z.string(),
  isActive: z.boolean(),
  hasServer: z.boolean(),
  hasClient: z.boolean(),
  serverChecksum: z.string().nullable(),
  clientChecksum: z.string().nullable(),
  blockDefinitions: z.array(z.record(z.string(), z.unknown())).nullable(),
  definitionsChecksum: z.string().nullable(),
  publisherPublicKey: z.string(),
  signature: z.string(),
  serverCode: z.string().nullable(),
  clientBundle: z.string().nullable(),
  capabilities: z.string().max(100_000).nullish(),
  capabilitiesChecksum: z.string().nullish(),
  settings: z.record(z.string(), z.unknown()).nullish(),
  storage: z.array(z.object({ key: z.string().max(512), value: z.string(), expiresAt: z.string().nullable() })).max(10_000).optional(),
}).superRefine((data, ctx) => {
  // Mirrors the superRefine in server/api/v1/dynamic-plugins/index.post.ts's install-body
  // schema — without this, a backup.json (user-editable before upload) could carry a
  // serverCode/clientBundle with its checksum field left absent, which the restore loop's
  // checksum check below only runs "if checksum present" and otherwise silently skips,
  // while the corresponding signature check substitutes 'none' for the missing checksum —
  // exactly the value that placeholder was signed over for a plugin that legitimately had
  // no server/client artifact at all. That let unsigned code through under a signature that
  // never actually covered it. Rejecting the shape here closes that off at the schema level,
  // matching the fail-closed contract every other install path already enforces.
  if (data.serverCode && !data.serverChecksum) {
    ctx.addIssue({ code: 'custom', message: 'serverChecksum is required when serverCode is present', path: ['serverChecksum'] })
  }
  if (data.clientBundle && !data.clientChecksum) {
    ctx.addIssue({ code: 'custom', message: 'clientChecksum is required when clientBundle is present', path: ['clientChecksum'] })
  }
  if (data.blockDefinitions && !data.definitionsChecksum) {
    ctx.addIssue({ code: 'custom', message: 'definitionsChecksum is required when blockDefinitions is present', path: ['definitionsChecksum'] })
  }
  if (data.capabilities && !data.capabilitiesChecksum) {
    ctx.addIssue({ code: 'custom', message: 'capabilitiesChecksum is required when capabilities is present', path: ['capabilitiesChecksum'] })
  }
})

const backupMembershipTierSchema = z.object({
  name: z.string(),
  description: z.string().nullable(),
  price: z.number(),
  currency: z.string(),
  interval: z.enum(['month', 'year', 'one_time']),
  features: z.array(z.string()),
  stripeProductId: z.string().nullable(),
  stripePriceId: z.string().nullable(),
  lsProductId: z.string().nullable(),
  lsVariantId: z.string().nullable(),
  paddleProductId: z.string().nullable(),
  isActive: z.boolean(),
})

export const nuxFlowBackupSchema = z.object({
  version: z.literal('1'),
  exportedAt: z.string(),
  site: z.object({
    name: z.string(),
    locale: z.string(),
    timezone: z.string(),
  }),
  settings: z.record(z.string(), z.unknown()),
  contentTypes: z.array(backupContentTypeSchema),
  content: z.array(backupContentItemSchema),
  taxonomies: z.array(backupTaxonomySchema),
  menus: z.array(backupMenuSchema),
  forms: z.array(backupFormSchema),
  media: z.array(backupMediaItemSchema),
  themes: z.array(backupThemeSchema),
  plugins: z.array(backupDynamicPluginSchema),
  // Capped: every entry can create an account and send an email through this site's
  // email provider, and a backup is user-editable before upload.
  users: z.array(backupUserRoleSchema).max(MAX_BACKUP_USERS),
  membershipTiers: z.array(backupMembershipTierSchema),
  redirects: z.array(backupRedirectSchema).optional(),
  classPasses: z.array(backupClassPassSchema).max(200).optional(),
  eventResources: z.array(backupEventResourceSchema).max(500).optional(),
  shop: z.object({ enabled: z.boolean() }).optional(),
  chatKnowledge: z.array(backupChatKnowledgeSchema).max(500).optional(),
  // Not capped: a longer list is restored up to MAX_BACKUP_COMMENTS with a warning.
  comments: z.array(backupCommentSchema).optional(),
  mailboxes: z.array(backupMailboxSchema).max(200).optional(),
}) satisfies z.ZodType<NuxFlowBackup>

// Parses and validates an uploaded backup.json against the schema above, throwing a
// standard 400 (not a raw ZodError) on anything malformed — the only path by which
// externally-supplied backup JSON should ever become a trusted `NuxFlowBackup` value.
export function parseBackupJson(raw: string): NuxFlowBackup {
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    throw badRequest('Backup file is not valid JSON')
  }
  const result = nuxFlowBackupSchema.safeParse(json)
  if (!result.success) {
    throw badRequest(`Backup file failed validation: ${result.error.issues[0]?.message ?? 'invalid shape'}`)
  }
  return result.data
}

// Replaces all occurrences of old image URLs with new ones throughout the backup JSON.
// Image URLs can appear anywhere in nested TipTap content, form fields, or menu items,
// so a single serialize/rewrite/parse pass over the whole document is the only reliably
// correct approach. One combined regex replaces every URL in one string scan instead of
// N sequential replaceAll() passes (N = urlMap.size), which is what actually scales badly.
export function rewriteImageUrls(backup: NuxFlowBackup, urlMap: Map<string, string>): NuxFlowBackup {
  if (urlMap.size === 0) return backup
  const pattern = new RegExp(
    [...urlMap.keys()].map(url => url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'),
    'g',
  )
  const json = JSON.stringify(backup).replace(pattern, oldUrl => urlMap.get(oldUrl) ?? oldUrl)
  return JSON.parse(json) as NuxFlowBackup
}

// ── Restore options and result shapes ─────────────────────────────────────────

export interface RestoreOptions {
  // 'site' is intentionally its own flag, separate from 'settings' — a theme's bundled
  // demo.json is also a NuxFlowBackup and always carries a placeholder `site` block (see
  // docs/development.md's demo.json example), but demo-import.post.ts never includes
  // 'site' in the `what` it passes to applyBackup(), so importing a theme's demo content
  // can never overwrite the live site's name/locale/timezone. Only the real restore route
  // (restore.post.ts) opts into 'site'.
  what: ('content' | 'settings' | 'menus' | 'taxonomies' | 'forms' | 'site' | 'themes' | 'plugins' | 'users' | 'membershipTiers' | 'redirects')[]
  conflictMode: 'skip' | 'overwrite' | 'archive'
  /**
   * Settings the site already has: 'replace' with the backup's or 'keep' them. Unset =
   * follow conflictMode ('overwrite' replaces), as before this option existed.
   */
  settingsMode?: 'keep' | 'replace'
  /** Which setting groups (shared/lib/setting-groups.ts) to restore. Unset = all of them. */
  settingsGroups?: SettingGroupId[]
  /** Author of newly created content items (a starter site's installer). Unset = none, as before. */
  authorId?: string
  /** Reads a file bundled in the backup .zip (digital products' downloads). Unset = none bundled. */
  readFile?: (path: string) => Uint8Array | undefined | Promise<Uint8Array | undefined>
}

export interface RestoreResult {
  site: { updated: boolean }
  content: { created: number; updated: number; skipped: number }
  taxonomies: { created: number }
  terms: { created: number }
  menus: { created: number }
  forms: { created: number }
  /** `kept`: the site's own value stayed (settingsMode 'keep'); `skipped`: in a group not restored. */
  settings: { updated: number; kept?: number; skipped?: number }
  themes: { created: number; updated: number; skipped: number }
  plugins: { created: number; updated: number; skipped: number; rejected: number }
  users: { created: number; updated: number; skipped: number }
  membershipTiers: { created: number; updated: number; skipped: number }
  redirects: { created: number; updated: number; skipped: number }
  /** Optional so callers that build a result by hand (tests, older code) still type-check. */
  classPasses?: { created: number; updated: number; skipped: number }
  eventResources?: { created: number; updated: number; skipped: number }
  chatKnowledge?: { created: number; updated: number; skipped: number }
  comments?: { created: number; skipped: number }
  mailboxes?: { created: number; updated: number; skipped: number }
  products?: { restored: number; files: number }
  availability?: { feeds: number; blocks: number }
  /** Hosting-plan limits that stopped part of the restore (their items count as skipped). */
  planLimits?: string[]
  /** Things restored only in part, in plain words (a missing intake form, a download left out). */
  warnings?: string[]
}

const MAX_RESTORE_WARNINGS = 50

export function addRestoreWarning(result: RestoreResult, message: string): void {
  result.warnings ??= []
  if (result.warnings.length < MAX_RESTORE_WARNINGS && !result.warnings.includes(message)) result.warnings.push(message)
}
