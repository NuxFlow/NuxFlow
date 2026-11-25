import type { SeoSettings } from './seo'
import type { AuditIssue, AuditIssueCode, SeoAuditResponse, SiteCheck } from '../../shared/lib/seo-types'

export interface AuditItemInput {
  id: string
  title: string
  path: string
  typeName: string | null
  isPublic: boolean
  seoTitle: string | null
  description: string | null
  hasOwnDescription: boolean
  ogImage: string | null
  noindex: boolean
  canonicalUrl: string | null
  /** Normalized internal `/...` paths linked from this page's body. */
  internalLinks?: string[]
}

export interface BrokenMenuLink {
  menuName: string
  label: string
  url: string
}

const BUILTIN_PUBLIC_PREFIXES = [
  '/blog', '/search', '/shop', '/checkout', '/account', '/login', '/register',
  '/forgot-password', '/reset-password', '/appointment', '/booking', '/rsvp',
  '/mailing-list', '/feed', '/rss', '/atom', '/sitemap', '/robots', '/llms',
]

/** Normalizes a site-internal href to a lowercase pathname without query/hash/trailing slash, or null if not an internal page link. */
export function normalizeInternalLinkPath(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null
  const noHash = trimmed.split('#')[0]!
  const pathname = noHash.split('?')[0]!
  if (!pathname || pathname === '/') return '/'
  if (pathname.startsWith('/api/') || pathname.startsWith('/admin') || pathname.startsWith('/_')) return null
  if (/\.[a-z0-9]{2,5}$/i.test(pathname)) return null
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  return clean.toLowerCase()
}

export function isBuiltinPublicPath(path: string): boolean {
  if (path === '/') return true
  return BUILTIN_PUBLIC_PREFIXES.some(p => path === p || path.startsWith(`${p}/`))
}

function collectLinksFromTipTap(node: unknown, out: Set<string>): void {
  if (!node || typeof node !== 'object') return
  const n = node as { marks?: Array<{ type?: string; attrs?: { href?: unknown } }>; content?: unknown[] }
  if (Array.isArray(n.marks)) {
    for (const m of n.marks) {
      if (m?.type === 'link' && typeof m.attrs?.href === 'string') {
        const p = normalizeInternalLinkPath(m.attrs.href)
        if (p) out.add(p)
      }
    }
  }
  if (Array.isArray(n.content)) {
    for (const child of n.content) collectLinksFromTipTap(child, out)
  }
}

function collectLinksFromValue(value: unknown, out: Set<string>): void {
  if (typeof value === 'string') {
    // Check raw HTML anchors inside rich-text block props as well as direct `/path` URL fields.
    if (value.startsWith('/')) {
      const p = normalizeInternalLinkPath(value)
      if (p) out.add(p)
    }
    else if (value.includes('href=')) {
      for (const m of value.matchAll(/href=["']([^"']+)["']/gi)) {
        const p = normalizeInternalLinkPath(m[1] ?? '')
        if (p) out.add(p)
      }
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectLinksFromValue(item, out)
    return
  }
  if (!value || typeof value !== 'object') return
  const obj = value as Record<string, unknown>
  if (obj.type === 'doc' && Array.isArray(obj.content)) {
    collectLinksFromTipTap(obj, out)
    return
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'image' || k === 'imageUrl' || k === 'backgroundImage' || k === 'src' || k === 'poster' || k === 'videoUrl' || k === 'audioUrl') continue
    collectLinksFromValue(v, out)
  }
}

/** Extracts normalized internal page links from TipTap or Canvas content JSON. */
export function extractInternalLinks(content: unknown): string[] {
  const out = new Set<string>()
  if (!content || typeof content !== 'object') return []
  const doc = content as Record<string, unknown>
  if (doc.type === 'doc') {
    collectLinksFromTipTap(doc, out)
  }
  else if (doc.type === 'canvas' || Array.isArray(doc.blocks)) {
    const walk = (blocks: unknown) => {
      if (!Array.isArray(blocks)) return
      for (const b of blocks) {
        if (!b || typeof b !== 'object') continue
        const block = b as { props?: Record<string, unknown>; children?: Record<string, unknown> }
        if (block.props) collectLinksFromValue(block.props, out)
        if (block.children && typeof block.children === 'object') {
          for (const kids of Object.values(block.children)) walk(kids)
        }
      }
    }
    walk(doc.blocks)
  }
  return [...out]
}

const TITLE_MAX = 60
const DESC_MIN = 50
const DESC_MAX = 160

/** Pure scoring logic for GET /api/v1/seo/audit — separated so it's unit-testable. */
export function buildSeoAudit(
  items: AuditItemInput[],
  seo: SeoSettings,
  opts: { truncated: boolean; validPaths?: Set<string>; brokenMenuLinks?: BrokenMenuLink[] },
): SeoAuditResponse {
  // Duplicates only matter among pages a search engine will actually index.
  const indexed = items.filter(i => i.isPublic && !i.noindex)
  const count = (values: (string | null)[]) => {
    const m = new Map<string, number>()
    for (const v of values) {
      if (!v) continue
      const key = v.trim().toLowerCase()
      m.set(key, (m.get(key) ?? 0) + 1)
    }
    return m
  }
  const titleCounts = count(indexed.map(i => i.seoTitle || i.title))
  const descCounts = count(indexed.map(i => i.description))

  const results = items.map((i) => {
    const issues: AuditIssue[] = []
    const effectiveTitle = (i.seoTitle || i.title).trim()
    const desc = i.description?.trim() ?? ''

    // Members-only/private pages aren't crawlable, so SEO checks don't apply to them.
    if (!i.isPublic) return { ...i, issues }
    if (i.noindex) {
      issues.push({ code: 'noindex', severity: 'info', message: 'Hidden from search engines (noindex)' })
      return { ...i, issues }
    }
    if (!desc) issues.push({ code: 'missing_description', severity: 'error', message: 'No meta description or excerpt — search engines will pick arbitrary text' })
    else if (desc.length < DESC_MIN) issues.push({ code: 'description_too_short', severity: 'warning', message: `Description is short (${desc.length} chars; aim for ${DESC_MIN}–${DESC_MAX})` })
    else if (desc.length > DESC_MAX) issues.push({ code: 'description_too_long', severity: 'warning', message: `Description will be truncated (${desc.length} chars; max ${DESC_MAX})` })
    if (desc && !i.hasOwnDescription) issues.push({ code: 'no_custom_description', severity: 'info', message: 'Using the excerpt as the meta description' })
    if (effectiveTitle.length > TITLE_MAX) issues.push({ code: 'title_too_long', severity: 'warning', message: `Title will be truncated (${effectiveTitle.length} chars; max ${TITLE_MAX})` })
    if ((titleCounts.get(effectiveTitle.toLowerCase()) ?? 0) > 1) issues.push({ code: 'duplicate_title', severity: 'warning', message: 'Another indexed page has the same title' })
    if (desc && (descCounts.get(desc.toLowerCase()) ?? 0) > 1) issues.push({ code: 'duplicate_description', severity: 'warning', message: 'Another indexed page has the same description' })
    if (i.ogImage?.startsWith('data:')) {
      issues.push({ code: 'inline_image', severity: 'warning', message: 'Featured image is stored inside the database — social networks can\'t fetch it. Move media to real storage (Settings → Media).' })
    } else if (!i.ogImage && !seo.ogImage) {
      issues.push({ code: 'missing_image', severity: 'warning', message: 'No featured/share image, and no site default' })
    }
    if (i.canonicalUrl) issues.push({ code: 'external_canonical', severity: 'info', message: `Canonical points to ${i.canonicalUrl}` })
    if (opts.validPaths && i.internalLinks?.length) {
      const broken = i.internalLinks.filter(p => !isBuiltinPublicPath(p) && !opts.validPaths!.has(p))
      if (broken.length) {
        const shown = broken.slice(0, 3).join(', ')
        const extra = broken.length > 3 ? ` (+${broken.length - 3} more)` : ''
        issues.push({
          code: 'broken_internal_link',
          severity: 'warning',
          message: `Broken internal link${broken.length === 1 ? '' : 's'}: ${shown}${extra}`,
        })
      }
    }
    return { ...i, issues }
  })

  const site: SiteCheck[] = []
  if (seo.noindex) site.push({ id: 'noindex', severity: 'error', message: 'The whole site is hidden from search engines (Global defaults → Search engine indexing).' })
  site.push(seo.description
    ? { id: 'description', severity: 'ok', message: 'Default meta description is set.' }
    : { id: 'description', severity: 'warning', message: 'No default meta description — the homepage and archive pages have no description.' })
  site.push(seo.ogImage
    ? { id: 'og_image', severity: 'ok', message: 'Default share image is set.' }
    : { id: 'og_image', severity: 'warning', message: 'No default share image — pages without a featured image share with no picture.' })
  site.push(seo.verification.google || seo.verification.bing
    ? { id: 'verification', severity: 'ok', message: 'Search engine verification is configured.' }
    : { id: 'verification', severity: 'info', message: 'No Google/Bing verification code — add one under Social & verification, unless the domain is verified by DNS.' })
  if (seo.aiCrawlers === 'disallow') site.push({ id: 'ai', severity: 'info', message: 'All AI crawlers are blocked — the site won\'t be cited by AI assistants.' })
  site.push(seo.indexnowEnabled
    ? { id: 'indexnow', severity: 'ok', message: 'IndexNow is on — Bing and others are notified of changes instantly.' }
    : { id: 'indexnow', severity: 'info', message: 'IndexNow is off (Indexing tab) — Bing, Yandex and others only see changes on their next crawl.' })
  if (opts.brokenMenuLinks) {
    if (opts.brokenMenuLinks.length) {
      const sample = opts.brokenMenuLinks.slice(0, 3).map(b => `"${b.label}" (${b.url}) in ${b.menuName}`).join(', ')
      const more = opts.brokenMenuLinks.length > 3 ? ` (+${opts.brokenMenuLinks.length - 3} more)` : ''
      site.push({
        id: 'menu_links',
        severity: 'warning',
        message: `${opts.brokenMenuLinks.length} broken navigation menu link${opts.brokenMenuLinks.length === 1 ? '' : 's'}: ${sample}${more}.`,
      })
    }
    else {
      site.push({ id: 'menu_links', severity: 'ok', message: 'All navigation menu links point to live pages.' })
    }
  }

  const withIssues = results.filter(r => r.issues.some(x => x.severity !== 'info'))
  const counts: Partial<Record<AuditIssueCode, number>> = {}
  for (const r of results) {
    for (const x of r.issues) counts[x.code] = (counts[x.code] ?? 0) + 1
  }

  return {
    summary: { total: results.length, indexed: indexed.length, withIssues: withIssues.length, counts, truncated: opts.truncated },
    site,
    items: results.filter(r => r.issues.length > 0),
  }
}
