// Planning helpers for the WordPress import, run in the browser on the parsed export (see
// wxr-parser.ts) before it's sent to the server in batches. Pure, so they're unit tested
// directly (tests/unit/wordpress-import.test.ts).
import { normalizeContentSlug, slugify } from './slug'
import type { ParsedWxr, WpItem } from './wxr-parser'

/**
 * WordPress nicenames aren't valid NuxFlow slugs as-is: non-Latin names are stored
 * percent-encoded (%e6%97%a5…) and older exports can carry uppercase. Maps each nicename
 * to a clean slug, unique within the list, keyed by the original so item assignments and
 * parent links still resolve. Worked out once for the whole file — the server receives
 * terms in batches, and a per-batch map could give two different terms the same slug.
 */
export function buildTermSlugMap(entries: [nicename: string, name: string][]): Map<string, string> {
  const out = new Map<string, string>()
  const used = new Set<string>()
  for (const [nicename, name] of entries) {
    let decoded = nicename
    try { decoded = decodeURIComponent(nicename) } catch { /* keep as-is */ }
    const base = slugify(decoded) || slugify(name) || 'term'
    let slug = base
    for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`
    used.add(slug)
    out.set(nicename, slug)
  }
  return out
}

/**
 * Category parent links as `{ slug, parentSlug }`. WXR's wp:category_parent references the
 * parent by nicename. Only a category that is itself on a parent loop loses its parent; one
 * merely nested under a loop keeps it (valid once the loop's own links are skipped).
 */
export function categoryParentLinks(
  categories: ParsedWxr['categories'],
  slugByNicename: Map<string, string>,
): { slug: string; parentSlug: string }[] {
  const links: { slug: string; parentSlug: string }[] = []
  for (const [nicename, cat] of categories) {
    if (!cat.parentSlug) continue
    const slug = slugByNicename.get(nicename)
    const parentSlug = slugByNicename.get(cat.parentSlug)
    if (!slug || !parentSlug) continue
    let cyclic = false
    const seen = new Set<string>()
    for (let cursor: string | null | undefined = cat.parentSlug; cursor && !seen.has(cursor); cursor = categories.get(cursor)?.parentSlug) {
      if (cursor === nicename) {
        cyclic = true
        break
      }
      seen.add(cursor)
    }
    if (!cyclic) links.push({ slug, parentSlug })
  }
  return links
}

/**
 * Resolves hierarchical slugs for WordPress pages (e.g. parent `about` + child `team` → `about/team`),
 * with cycle protection. Non-page items keep their normalized flat slug.
 */
export function resolveWordPressItemSlugs(items: WpItem[]): string[] {
  const baseSlug = (item: WpItem, idx: number) =>
    normalizeContentSlug(item.slug) || slugify(item.title) || `wp-item-${idx + 1}`

  const pageById = new Map<string, { idx: number; item: WpItem }>()
  items.forEach((item, idx) => {
    if (item.postType === 'page' && item.postId) {
      pageById.set(item.postId, { idx, item })
    }
  })

  return items.map((item, idx) => {
    const leaf = baseSlug(item, idx)
    if (item.postType !== 'page' || !item.parentId) return leaf

    const segments = [leaf]
    const seen = new Set<string>(item.postId ? [item.postId] : [])
    let cursor: string | null = item.parentId
    while (cursor && !seen.has(cursor) && segments.length < 6) {
      seen.add(cursor)
      const parent = pageById.get(cursor)
      if (!parent) break
      segments.unshift(baseSlug(parent.item, parent.idx))
      cursor = parent.item.parentId
    }
    return segments.join('/')
  })
}

export interface WordPressRedirectPlan {
  from: string
  to: string
}

/**
 * Builds 301 redirect rules for imported published items from their old WordPress addresses:
 * - original `<link>` pathname (e.g. `/2024/05/12/my-post/` or `/blog/my-post/`)
 * - date-based permalink `/YYYY/MM/DD/slug` for posts
 * - plain-permalink query URL `/?p=123` (or `/?page_id=123` for pages)
 */
export function buildWordPressRedirects(
  items: WpItem[],
  resolvedSlugs: string[],
): WordPressRedirectPlan[] {
  const seen = new Set<string>()
  const out: WordPressRedirectPlan[] = []
  const add = (from: string, to: string) => {
    const normFrom = from.trim().toLowerCase().replace(/\/+$/, '') || '/'
    const normTo = to.trim().toLowerCase().replace(/\/+$/, '') || '/'
    if (!normFrom || normFrom === '/' || normFrom === normTo) return
    if (seen.has(normFrom)) return
    seen.add(normFrom)
    out.push({ from: normFrom, to })
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!
    if (item.status !== 'published') continue
    const finalSlug = resolvedSlugs[i]
    if (!finalSlug) continue
    const target = finalSlug === 'home' ? '/' : `/${finalSlug}`

    // 1. Original <link> pathname (if it differs from target)
    if (item.link) {
      try {
        const u = new URL(item.link)
        if (u.pathname && u.pathname !== '/') {
          add(u.pathname, target)
        }
      } catch { /* ignore invalid link */ }
    }

    // 2. Standard WordPress date permalink `/YYYY/MM/DD/slug` for posts
    if (item.postType === 'post' && item.publishedAt) {
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(item.publishedAt)
      if (m) {
        const leaf = finalSlug.split('/').pop()!
        add(`/${m[1]}/${m[2]}/${m[3]}/${leaf}`, target)
      }
    }

    // 3. Plain-permalink query ID (`/?p=123` or `/?page_id=123`)
    if (item.postId && /^\d+$/.test(item.postId)) {
      const param = item.postType === 'page' ? 'page_id' : 'p'
      const qFrom = `/?${param}=${item.postId}`
      if (!seen.has(qFrom)) {
        seen.add(qFrom)
        out.push({ from: qFrom, to: target })
      }
    }
  }

  return out
}

export interface ImportedMenuNode {
  id: string
  label: string
  url: string
  target?: '_blank'
  children: ImportedMenuNode[]
}

export interface ImportedMenuPlan {
  name: string
  items: ImportedMenuNode[]
}

/** Builds nested NuxFlow menu trees from parsed WordPress `nav_menu` + `nav_menu_item` records. */
export function buildWordPressMenus(
  parsed: Pick<ParsedWxr, 'menus' | 'menuItems' | 'items'>,
  resolvedSlugs: string[],
): ImportedMenuPlan[] {
  const slugByPostId = new Map<string, { slug: string; title: string }>()
  parsed.items.forEach((item, idx) => {
    if (item.postId && resolvedSlugs[idx]) {
      slugByPostId.set(item.postId, { slug: resolvedSlugs[idx]!, title: item.title })
    }
  })

  const out: ImportedMenuPlan[] = []
  for (const menu of parsed.menus) {
    const rawItems = parsed.menuItems
      .filter(mi => mi.menuSlug === menu.slug)
      .sort((a, b) => a.order - b.order)
    if (rawItems.length === 0) continue

    const nodes = new Map<string, ImportedMenuNode>()
    for (const mi of rawItems) {
      const linked = mi.objectId ? slugByPostId.get(mi.objectId) : undefined
      const url = mi.type === 'custom' && mi.url
        ? mi.url
        : linked
          ? (linked.slug === 'home' ? '/' : `/${linked.slug}`)
          : (mi.url || '#')
      const label = mi.title || linked?.title || url
      nodes.set(mi.id, {
        id: `wp-menu-${mi.id}`,
        label: label.slice(0, 120),
        url: url.slice(0, 500),
        ...(mi.newTab ? { target: '_blank' as const } : {}),
        children: [],
      })
    }

    const roots: ImportedMenuNode[] = []
    for (const mi of rawItems) {
      const node = nodes.get(mi.id)!
      if (mi.parentId && mi.parentId !== mi.id && nodes.has(mi.parentId)) {
        nodes.get(mi.parentId)!.children.push(node)
      } else {
        roots.push(node)
      }
    }

    if (roots.length > 0) out.push({ name: menu.name.slice(0, 120), items: roots })
  }

  return out
}

/** Every image to import: attachments plus inline `<img src>` URLs, de-duplicated. */
export function collectImageUrls(parsed: Pick<ParsedWxr, 'attachments' | 'items'>): string[] {
  const urls = new Set<string>()
  for (const att of parsed.attachments) {
    if (/^https?:\/\//i.test(att.url)) urls.add(att.url)
  }
  for (const item of parsed.items) {
    for (const m of item.content.matchAll(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/g)) urls.add(m[1]!)
  }
  return [...urls]
}

/**
 * Splits items into request-sized batches: at most `maxItems` per batch, and a new batch
 * once the items' text passes `maxChars` (a long post can be a lot of HTML). A single item
 * bigger than `maxChars` still gets a batch of its own.
 */
export function batchItems<T extends Pick<WpItem, 'content'>>(items: T[], maxItems: number, maxChars: number): T[][] {
  const batches: T[][] = []
  let current: T[] = []
  let chars = 0
  for (const item of items) {
    const size = item.content.length
    if (current.length > 0 && (current.length >= maxItems || chars + size > maxChars)) {
      batches.push(current)
      current = []
      chars = 0
    }
    current.push(item)
    chars += size
  }
  if (current.length > 0) batches.push(current)
  return batches
}

export interface WordPressExportSummary {
  /** Items by WordPress post type (`post`, `page`, custom types), most first. */
  types: Array<{ type: string; count: number }>
  published: number
  drafts: number
  scheduled: number
  categories: number
  tags: number
  images: number
  /** Approved and pending only — spam and trash are never imported. */
  comments: number
  menus: number
  authors: number
  /** The first few titles, to check it's the right site's export. */
  sampleTitles: string[]
}

/**
 * What an export holds, shown before anything is imported (QA GAP-019: there was no
 * preview, so the first sign of a wrong file was a half-finished import).
 */
export function summarizeWordPressExport(parsed: ParsedWxr, sample = 8): WordPressExportSummary {
  const byType = new Map<string, number>()
  let published = 0
  let drafts = 0
  let scheduled = 0
  let comments = 0
  for (const item of parsed.items) {
    byType.set(item.postType, (byType.get(item.postType) ?? 0) + 1)
    if (item.status === 'published') published++
    else if (item.status === 'scheduled') scheduled++
    else drafts++
    comments += item.comments.filter(c => c.status === 'approved' || c.status === 'pending').length
  }
  return {
    types: [...byType].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)),
    published,
    drafts,
    scheduled,
    categories: parsed.categories.size,
    tags: parsed.tags.size,
    images: collectImageUrls(parsed).length,
    comments,
    menus: parsed.menus.length,
    authors: parsed.authors.size,
    sampleTitles: parsed.items.slice(0, sample).map(i => i.title || '(untitled)'),
  }
}
