import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core'
import { sql } from 'drizzle-orm'
import { sites } from './sites'
import { users } from './users'

export interface MediaVariantEntry {
  key: string
  url: string
  size?: number
}

export type MediaVariantsMap = Record<string, MediaVariantEntry>

export const media = sqliteTable('media', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  uploadedBy: text('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
  filename: text('filename').notNull(),
  originalName: text('original_name').notNull(),
  mimeType: text('mime_type').notNull(),
  size: integer('size').notNull(),
  width: integer('width'),
  height: integer('height'),
  url: text('url').notNull(),
  storageProvider: text('storage_provider', { enum: ['cloudflare', 'local', 'r2'] }).notNull().default('cloudflare'),
  storageKey: text('storage_key').notNull(),
  altText: text('alt_text'),
  caption: text('caption'),
  focalX: integer('focal_x'),
  focalY: integer('focal_y'),
  // Deliberately NOT a DB-level FK to mediaFolders — see the comment on
  // mediaFolders.parentId below for why (adding it via the required table-rebuild
  // migration would trigger its own ON DELETE SET NULL action against every row during
  // that migration's DROP TABLE step). media/folders/[id].delete.ts already nulls this
  // out explicitly before removing a folder.
  folderId: text('folder_id'),
  /** Pre-generated responsive WebP variants keyed by pixel width (e.g. "400", "960", "1600"). */
  variants: text('variants', { mode: 'json' }).$type<MediaVariantsMap>(),
  variantBytes: integer('variant_bytes').notNull().default(0),
  metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>(),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_media_site_folder').on(t.siteId, t.folderId),
  index('idx_media_folder').on(t.folderId),
  index('idx_media_site_url').on(t.siteId, t.url),
  index('idx_media_site_created').on(t.siteId, t.createdAt),
])

export const mediaFolders = sqliteTable('media_folders', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  // Deliberately NOT a DB-level self-reference: SQLite/D1's table-rebuild migration
  // strategy (needed to add a FK to an already-existing column) does a genuine
  // "DROP TABLE" on the old table — with an ON DELETE SET NULL FK already declared on the
  // new table pointing at it, that DROP's implicit whole-table DELETE triggers the SET
  // NULL action for every row (confirmed via sqlite.org/foreignkeys.html: dropping a
  // table "may invoke foreign key actions"), silently nulling every parentId/folderId in
  // the table as a side effect of the migration itself, on real D1. Enforced in
  // application code instead — see folders/[id].delete.ts, which nulls children's
  // parentId explicitly before removing the parent folder.
  parentId: text('parent_id'),
  name: text('name').notNull(),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_media_folders_site').on(t.siteId),
  // Covers folders/[id].delete.ts's reparenting UPDATE (WHERE site_id = ? AND
  // parent_id = ?) — without this, promoting a deleted folder's children to root level
  // is a full per-site scan on every folder delete.
  index('idx_media_folders_site_parent').on(t.siteId, t.parentId),
])

export const videoAssets = sqliteTable('video_assets', {
  id: text('id').primaryKey(),
  siteId: text('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  uploadedBy: text('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
  cloudflareStreamId: text('cloudflare_stream_id').notNull(),
  title: text('title').notNull(),
  duration: integer('duration'),
  thumbnailUrl: text('thumbnail_url'),
  status: text('status', { enum: ['ready', 'processing', 'failed', 'uploading'] }).notNull().default('uploading'),
  size: integer('size'),
  /** Plays only with a signed link (Stream's requireSignedURLs) — see apps/nuxflow/server/utils/stream.ts. */
  isPrivate: integer('is_private', { mode: 'boolean' }).notNull().default(false),
  /**
   * Whose Cloudflare Stream account holds the video: the site's own (its settings, or the
   * deployment's env vars on an ordinary install) or, for a hosted customer without one,
   * the platform operator's — counted against the plan's video minutes.
   */
  streamAccount: text('stream_account', { enum: ['site', 'platform'] }).notNull().default('site'),
  /**
   * Stopped by the plan's "video minutes watched a month" (stream.ts): Stream requires
   * signed links for it, and none are given out until the allowance resets or grows. Stream
   * requires signed links whenever `is_private || watch_paused`.
   */
  watchPaused: integer('watch_paused', { mode: 'boolean' }).notNull().default(false),
  reservedMinutes: integer('reserved_minutes').notNull().default(0),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_video_assets_site').on(t.siteId),
  index('idx_video_assets_site_stream').on(t.siteId, t.cloudflareStreamId),
  index('idx_video_assets_stuck').on(t.status, t.createdAt).where(sql`${t.status} IN ('processing', 'uploading')`),
  index('idx_video_assets_platform').on(t.siteId).where(sql`${t.streamAccount} = 'platform'`),
])
