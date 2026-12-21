// The content list's display rules (pages/admin/content/index.vue), as plain functions so
// they're unit-tested (tests/unit/content-list.test.ts).
import type { ContentListItem } from '#shared/lib/content-list-types'
import { formatMoney } from '#shared/lib/money'
import { TRASH_DAYS } from '#shared/lib/content-trash'

/** "Every type" in the type menu (no ?type= in the address). */
export const ALL_CONTENT_TYPES = 'all'
export const CONTENT_LIST_PAGE_SIZE = 50

export const CONTENT_STATUS_OPTIONS = [
  { label: 'Any status', value: 'all' },
  { label: 'Draft', value: 'draft' },
  { label: 'In review', value: 'review' },
  { label: 'Scheduled', value: 'scheduled' },
  { label: 'Published', value: 'published' },
  { label: 'Archived', value: 'archived' },
  { label: 'Trash', value: 'trashed' },
]

export type ContentListSort = 'updated' | 'oldest' | 'title' | 'published'
export const CONTENT_SORT_OPTIONS: { label: string; value: ContentListSort }[] = [
  { label: 'Recently updated', value: 'updated' },
  { label: 'Recently published', value: 'published' },
  { label: 'Title A–Z', value: 'title' },
  { label: 'Oldest first', value: 'oldest' },
]

type BadgeColor = 'success' | 'neutral' | 'info' | 'warning' | 'error' | 'primary'
const STATUS_COLOR: Record<string, BadgeColor> = {
  published: 'success',
  draft: 'neutral',
  scheduled: 'info',
  archived: 'warning',
  review: 'warning',
  trashed: 'error',
}
export function contentStatusColor(status: string): BadgeColor {
  return STATUS_COLOR[status] ?? 'neutral'
}

/** "£10.00", or a range when the variants' prices differ; "—" with no price. */
export function productPriceLabel(row: Pick<ContentListItem, 'priceMinMinor' | 'priceMaxMinor' | 'currency'>): string {
  if (row.priceMinMinor === null || row.priceMinMinor === undefined) return '—'
  const currency = row.currency || 'GBP'
  const min = formatMoney(row.priceMinMinor, currency)
  if (row.priceMaxMinor != null && row.priceMaxMinor !== row.priceMinMinor) {
    return `${min} – ${formatMoney(row.priceMaxMinor, currency)}`
  }
  return min
}

/** Days until the nightly prune deletes a trashed item for good (content-trash.ts). */
export function trashDaysLeft(row: Pick<ContentListItem, 'trashedAt'>, now = Date.now()): number | null {
  if (!row.trashedAt) return null
  const ends = new Date(row.trashedAt).getTime() + TRASH_DAYS * 86_400_000
  return Math.max(0, Math.ceil((ends - now) / 86_400_000))
}

/**
 * Page views (last 30 days) for a row, from Analytics' views by path. The row's own public
 * path when the list sent one; otherwise the addresses it could have had.
 */
export function viewsForRow(
  row: Pick<ContentListItem, 'path' | 'slug' | 'typeSlug'>,
  viewsByPath: Record<string, number>,
  listedTypeSlug: string,
): number {
  if (row.path) return viewsByPath[row.path] ?? 0
  const type = row.typeSlug ?? listedTypeSlug
  const candidates = [
    `/${row.slug}`,
    type === 'post' ? `/blog/${row.slug}` : null,
    type === 'event' ? `/events/${row.slug}` : null,
    row.slug === 'home' ? '/' : null,
  ].filter((p): p is string => Boolean(p))
  for (const p of candidates) {
    if (viewsByPath[p] !== undefined) return viewsByPath[p]!
  }
  return 0
}

/** Why a redirect address typed when trashing a live page won't do, or null when it will. */
export function trashRedirectProblem(value: string): string | null {
  const v = value.trim()
  if (!v) return 'Enter the address to send visitors to.'
  if ((v.startsWith('/') && !v.startsWith('//')) || /^https?:\/\/[^/]/i.test(v)) return null
  return 'Start with / for a page on this site, or https:// for another site.'
}

export type ContentBulkAction = 'published' | 'draft' | 'review' | 'archived' | 'trash' | 'restore' | 'purge'

/** "3 items <done>" after a bulk action. */
export const CONTENT_BULK_DONE: Record<ContentBulkAction, string> = {
  published: 'published',
  draft: 'moved to drafts',
  review: 'sent for review',
  archived: 'archived',
  trash: 'moved to the Trash',
  restore: 'restored as drafts',
  purge: 'deleted for good',
}
