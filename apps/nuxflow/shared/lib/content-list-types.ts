// What GET /api/v1/content sends (server/api/v1/content/index.get.ts): one page of a content
// type's items, for Admin → Content and the menu editor's page picker. Import-free.

export type ContentStatus = 'draft' | 'review' | 'published' | 'scheduled' | 'archived' | 'trashed'

export interface ContentListItem {
  id: string
  title: string
  slug: string
  status: ContentStatus
  publishedAt: string | null
  updatedAt: string
  authorId: string | null
  /** Bumped on every save (the editor's optimistic lock). */
  version: number
  locale: string
  /** Set on a translation: the item it was translated from. */
  sourceItemId: string | null
  eventStartAt: string | null
  eventEndAt: string | null
  eventAllDay: boolean | null
  /** When it went into the Trash (status 'trashed'); deleted for good TRASH_DAYS later. */
  trashedAt: string | null
  typeId: string
  /** With `type=all`: the item's type, by slug and singular name ("post", "Post"). */
  typeSlug?: string | null
  typeName?: string | null
  /** The item's public address (`/`, `/about`, `/es/about`), for the team's list; absent for a delta sync. */
  path?: string
  /** With `?seo=1` (SEO → Bulk edit): the item's own search title, description and robots. */
  seoTitle?: string | null
  seoDescription?: string | null
  metaRobots?: string | null
  /** The author's name, for the team's list; absent for a delta sync. */
  authorName?: string | null
  /** Product summary for the team's Products list (min/max variant price in minor units, stock total). */
  priceMinMinor?: number | null
  priceMaxMinor?: number | null
  currency?: string | null
  stockTotal?: number | null
  lowStock?: boolean
}

export interface ContentListResponse {
  items: ContentListItem[]
  /** The content type listed (its whole row; only these are relied on). `slug: 'all'` with `type=all`. */
  type: { id: string; slug: string; name: string }
  page: number
  limit: number
  /** Left out for a delta sync (`updatedAfter`), which returns every changed item at once. */
  total?: number
  /** Everyone who wrote an item of this type, for the team list's Author filter (first page only). */
  authors?: Array<{ id: string; name: string }>
}
