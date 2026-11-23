import { and, eq, or, sql } from 'drizzle-orm'
import { contentItems, siteSettings } from '@nuxflow/db/schema'
import type { Db } from './db'

// Where a media library file is used on its site: pages and posts (body, featured/share
// image, settings, custom fields) and site settings (logo, favicon, share image…). Found by
// the file's storage key — a ULID that appears in every URL form the file has (R2 public
// URL, /_nuxflow/media/<key>, Cloudflare Images delivery URL) — with the same cheap
// instr() scan the storage-migration tool uses, so no index is needed.

export interface MediaUsage {
  items: { id: string; title: string; slug: string; status: string }[]
  /** Site setting keys that point at the file (e.g. `theme.logo_url`). */
  settings: string[]
}

const MAX_USAGE_ITEMS = 50

export async function findMediaUsage(db: Db, siteId: string, file: { url: string; storageKey: string | null }): Promise<MediaUsage> {
  // The key, or the URL itself for a row without one. Too short a needle would match
  // unrelated text, so a key under 10 characters falls back to the URL too.
  const needle = file.storageKey && file.storageKey.length >= 10 ? file.storageKey : file.url
  if (!needle) return { items: [], settings: [] }

  const [items, settings] = await Promise.all([
    db.select({ id: contentItems.id, title: contentItems.title, slug: contentItems.slug, status: contentItems.status })
      .from(contentItems)
      .where(and(
        eq(contentItems.siteId, siteId),
        or(
          sql`instr(CAST(${contentItems.content} AS TEXT), ${needle}) > 0`,
          sql`instr(${contentItems.ogImage}, ${needle}) > 0`,
          sql`instr(CAST(${contentItems.settings} AS TEXT), ${needle}) > 0`,
          sql`instr(CAST(${contentItems.fields} AS TEXT), ${needle}) > 0`,
        ),
      ))
      .limit(MAX_USAGE_ITEMS),
    db.select({ key: siteSettings.key })
      .from(siteSettings)
      .where(and(eq(siteSettings.siteId, siteId), sql`instr(CAST(${siteSettings.value} AS TEXT), ${needle}) > 0`))
      .limit(MAX_USAGE_ITEMS),
  ])
  return { items, settings: settings.map(s => s.key) }
}

export function isMediaInUse(usage: MediaUsage): boolean {
  return usage.items.length > 0 || usage.settings.length > 0
}
