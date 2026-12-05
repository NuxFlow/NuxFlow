import type { SeoSettings } from './seo'
import type { AuditIssue, AuditIssueCode, SeoAuditResponse, SiteCheck } from '../../shared/lib/seo-types'

export interface AuditItemInput {
  id: string
  title: string
  path: string
  slug?: string
  typeSlug?: string | null
  typeName: string | null
  isPublic: boolean
  seoTitle: string | null
  description: string | null
  hasOwnDescription: boolean
  ogImage: string | null
  noindex: boolean
  canonicalUrl: string | null
  focusKeyword?: string | null
  /** Normalized internal `/...` paths linked from this page's body. */
  internalLinks?: string[]
  /** Links to other websites from this page's body (normalizeExternalLink()). */
  externalLinks?: string[]
  /** Image URLs referenced in the page's body. */
  imageUrls?: string[]
  /** Number of images in the page's body missing alt text. */
  missingAltImages?: number
  /** Number of H1 headings found in the page's body. */
  h1Count?: number
  /** True when the item uses the Canvas block editor (which owns its own H1). */
  isCanvas?: boolean
  /** Approximate word count of the page's body text. */
  wordCount?: number
  /** Extracted plain text of the page body (for focus-keyword coverage). */
  bodyText?: string
}

export interface ContentAuditSignals {
  internalLinks: string[]
  externalLinks: string[]
  imageUrls: string[]
  missingAltImages: number
  h1Count: number
  isCanvas: boolean
  wordCount: number
  bodyText: string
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

/** An http(s) link to another website, without its #fragment, or null for anything else. */
export function normalizeExternalLink(raw: string): string | null {
  const trimmed = raw.trim()
  if (!/^https?:\/\//i.test(trimmed) || trimmed.length > 2048) return null
  try {
    const url = new URL(trimmed)
    if (!url.hostname.includes('.')) return null
    url.hash = ''
    return url.toString()
  } catch {
    return null
  }
}

/** Block props (and nested item fields) holding a link, by key: url, href, link, buttonUrl… */
const LINK_KEY_RE = /(?:url|href|link)$/i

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

interface SignalAcc {
  links: Set<string>
  external: Set<string>
  images: Set<string>
  missingAlt: number
  h1Count: number
  textChunks: string[]
}

function decodeAmp(href: string): string {
  return href.replace(/&amp;/g, '&')
}

function stripHtmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function scanHtmlSignals(html: string, acc: SignalAcc): void {
  if (html.includes('href=')) {
    for (const m of html.matchAll(/href=["']([^"']+)["']/gi)) {
      const p = normalizeInternalLinkPath(m[1] ?? '')
      if (p) acc.links.add(p)
      const ext = normalizeExternalLink(decodeAmp(m[1] ?? ''))
      if (ext) acc.external.add(ext)
    }
  }
  if (/<img\b/i.test(html)) {
    for (const m of html.matchAll(/<img\b([^>]*)>/gi)) {
      const attrs = m[1] ?? ''
      const src = /\bsrc=["']([^"']+)["']/i.exec(attrs)?.[1]?.trim()
      if (src) acc.images.add(src)
      const alt = /\balt=["']([^"']*)["']/i.exec(attrs)?.[1]?.trim()
      if (!alt) acc.missingAlt++
    }
  }
  if (/<h1\b/i.test(html)) {
    for (const _ of html.matchAll(/<h1\b/gi)) acc.h1Count++
  }
  const plain = stripHtmlToText(html)
  if (plain) acc.textChunks.push(plain)
}

function collectFromTipTap(node: unknown, acc: SignalAcc): void {
  if (!node || typeof node !== 'object') return
  const n = node as {
    type?: string
    text?: unknown
    attrs?: Record<string, unknown>
    marks?: Array<{ type?: string; attrs?: { href?: unknown } }>
    content?: unknown[]
  }
  if (n.type === 'heading' && Number(n.attrs?.level) === 1) {
    acc.h1Count++
  }
  if (n.type === 'image') {
    const src = typeof n.attrs?.src === 'string' ? n.attrs.src.trim() : ''
    if (src) acc.images.add(src)
    const alt = typeof n.attrs?.alt === 'string' ? n.attrs.alt.trim() : ''
    if (!alt) acc.missingAlt++
  }
  if (typeof n.text === 'string' && n.text.trim()) {
    acc.textChunks.push(n.text)
  }
  if (Array.isArray(n.marks)) {
    for (const m of n.marks) {
      if (m?.type === 'link' && typeof m.attrs?.href === 'string') {
        const p = normalizeInternalLinkPath(m.attrs.href)
        if (p) acc.links.add(p)
        const ext = normalizeExternalLink(m.attrs.href)
        if (ext) acc.external.add(ext)
      }
    }
  }
  if (Array.isArray(n.content)) {
    for (const child of n.content) collectFromTipTap(child, acc)
  }
}

const IMAGE_PROP_KEYS = new Set(['image', 'imageUrl', 'backgroundImage', 'src', 'poster', 'videoUrl', 'audioUrl'])
const TEXT_PROP_KEYS = new Set(['headline', 'title', 'heading', 'sectionTitle', 'subtitle', 'subtext', 'description', 'sectionDesc', 'text', 'quote', 'caption', 'body', 'label', 'question', 'answer'])

function parseJsonArray(v: unknown): unknown[] {
  if (Array.isArray(v)) return v
  if (typeof v !== 'string' || !v.trim().startsWith('[')) return []
  try {
    const parsed = JSON.parse(v)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function collectFromBlock(block: { type?: string; props?: Record<string, unknown>; children?: Record<string, unknown> }, acc: SignalAcc): void {
  const p = block.props ?? {}

  if (block.type === 'canvas-hero' && typeof p.headline === 'string' && p.headline.trim()) {
    acc.h1Count++
  }
  if (block.type === 'canvas-image') {
    const src = typeof p.src === 'string' ? p.src.trim() : ''
    if (src) {
      acc.images.add(src)
      if (typeof p.alt !== 'string' || !p.alt.trim()) acc.missingAlt++
    }
  }
  if (block.type === 'canvas-gallery' || block.type === 'canvas-carousel') {
    for (const item of parseJsonArray(p.images)) {
      if (typeof item === 'string' && item.trim()) {
        acc.images.add(item.trim())
        acc.missingAlt++
      } else if (item && typeof item === 'object') {
        const img = item as { url?: unknown; src?: unknown; alt?: unknown }
        const url = typeof img.url === 'string' ? img.url.trim() : typeof img.src === 'string' ? img.src.trim() : ''
        if (url) {
          acc.images.add(url)
          if (typeof img.alt !== 'string' || !img.alt.trim()) acc.missingAlt++
        }
      }
    }
  }

  for (const [k, v] of Object.entries(p)) {
    if (IMAGE_PROP_KEYS.has(k)) {
      if (typeof v === 'string' && v.trim() && (k === 'image' || k === 'imageUrl' || k === 'backgroundImage' || k === 'src')) {
        acc.images.add(v.trim())
      }
      continue
    }
    if (typeof v === 'string') {
      if (v.startsWith('/')) {
        const path = normalizeInternalLinkPath(v)
        if (path) acc.links.add(path)
      } else if (LINK_KEY_RE.test(k) && normalizeExternalLink(v)) {
        acc.external.add(normalizeExternalLink(v)!)
      } else if (v.includes('<')) {
        scanHtmlSignals(v, acc)
      } else if (TEXT_PROP_KEYS.has(k) && v.trim()) {
        acc.textChunks.push(v.trim())
      }
    } else if (v && typeof v === 'object') {
      const obj = v as Record<string, unknown>
      if (obj.type === 'doc' && Array.isArray(obj.content)) {
        collectFromTipTap(obj, acc)
      } else {
        collectLinksFromNested(v, acc)
      }
    }
  }

  if (block.children && typeof block.children === 'object') {
    for (const kids of Object.values(block.children)) {
      if (!Array.isArray(kids)) continue
      for (const child of kids) {
        if (child && typeof child === 'object') {
          collectFromBlock(child as { type?: string; props?: Record<string, unknown>; children?: Record<string, unknown> }, acc)
        }
      }
    }
  }
}

function collectLinksFromNested(value: unknown, acc: SignalAcc): void {
  if (typeof value === 'string') {
    if (value.startsWith('/')) {
      const p = normalizeInternalLinkPath(value)
      if (p) acc.links.add(p)
    } else if (value.includes('<')) {
      scanHtmlSignals(value, acc)
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectLinksFromNested(item, acc)
    return
  }
  if (!value || typeof value !== 'object') return
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (IMAGE_PROP_KEYS.has(k)) continue
    if (typeof v === 'string' && LINK_KEY_RE.test(k)) {
      const ext = normalizeExternalLink(v)
      if (ext) acc.external.add(ext)
    }
    if (typeof v === 'string' && TEXT_PROP_KEYS.has(k) && v.trim() && !v.includes('<') && !v.startsWith('/')) {
      acc.textChunks.push(v.trim())
    }
    collectLinksFromNested(v, acc)
  }
}

/** Extracts links, images, missing alt counts, H1 counts, and word count from TipTap or Canvas content JSON. */
export function analyzeContentForAudit(content: unknown): ContentAuditSignals {
  const acc: SignalAcc = {
    links: new Set(),
    external: new Set(),
    images: new Set(),
    missingAlt: 0,
    h1Count: 0,
    textChunks: [],
  }
  let isCanvas = false
  if (typeof content === 'string') {
    scanHtmlSignals(content, acc)
  } else if (content && typeof content === 'object') {
    const doc = content as Record<string, unknown>
    if (doc.type === 'doc') {
      collectFromTipTap(doc, acc)
    } else if (doc.type === 'canvas' || Array.isArray(doc.blocks)) {
      isCanvas = true
      if (Array.isArray(doc.blocks)) {
        for (const b of doc.blocks) {
          if (b && typeof b === 'object') {
            collectFromBlock(b as { type?: string; props?: Record<string, unknown>; children?: Record<string, unknown> }, acc)
          }
        }
      }
    }
  }
  const bodyText = acc.textChunks.join(' ').replace(/\s+/g, ' ').trim()
  const wordCount = bodyText ? bodyText.split(/\s+/).length : 0
  return {
    internalLinks: [...acc.links],
    externalLinks: [...acc.external],
    imageUrls: [...acc.images],
    missingAltImages: acc.missingAlt,
    h1Count: acc.h1Count,
    isCanvas,
    wordCount,
    bodyText,
  }
}

/** Extracts normalized internal page links from TipTap or Canvas content JSON. */
export function extractInternalLinks(content: unknown): string[] {
  return analyzeContentForAudit(content).internalLinks
}

const TITLE_MAX = 60
const DESC_MIN = 50
const DESC_MAX = 160
const SLUG_MAX = 75
const POST_MIN_WORDS = 300
const PAGE_MIN_WORDS = 100
export const LARGE_IMAGE_BYTES = 1_000_000

function isPreviewAddress(host: string): boolean {
  return host.endsWith('.workers.dev') || host === 'localhost' || host.endsWith('.localhost') || /^(?:127\.|\[?::1)/.test(host)
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** Pure scoring logic for GET /api/v1/seo/audit — separated so it's unit-testable. */
export function buildSeoAudit(
  items: AuditItemInput[],
  seo: SeoSettings,
  opts: {
    truncated: boolean
    validPaths?: Set<string>
    brokenMenuLinks?: BrokenMenuLink[]
    menuLinkedPaths?: Set<string>
    /** Map of image URL -> byte size for images exceeding LARGE_IMAGE_BYTES. */
    largeImageSizes?: Map<string, number>
    /** The site's stored address (sites.domain), for the preview-address check. */
    siteDomain?: string
    /** Outbound links' background check results (outbound-links.ts), by URL. */
    outboundLinks?: Map<string, { broken: string | null; checked: boolean }>
  },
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

  // Inbound link map across all published pages + menus (for orphan-page detection).
  const inboundPaths = new Set<string>(opts.menuLinkedPaths ?? [])
  for (const item of items) {
    const self = item.path.toLowerCase()
    for (const link of item.internalLinks ?? []) {
      if (link !== self) inboundPaths.add(link)
    }
  }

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
    } else if (!i.ogImage && !seo.ogImage && !(seo.autoShareImages && i.path !== '/')) {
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

    if (opts.outboundLinks && i.externalLinks?.length) {
      const broken = i.externalLinks.flatMap((u) => {
        const reason = opts.outboundLinks!.get(u)?.broken
        return reason ? [`${u} (${reason})`] : []
      })
      if (broken.length) {
        const extra = broken.length > 3 ? ` (+${broken.length - 3} more)` : ''
        issues.push({
          code: 'broken_outbound_link',
          severity: 'warning',
          message: `Link${broken.length === 1 ? '' : 's'} to another site not working: ${broken.slice(0, 3).join(', ')}${extra}`,
        })
      }
    }

    if (i.missingAltImages && i.missingAltImages > 0) {
      issues.push({
        code: 'missing_alt_text',
        severity: 'warning',
        message: `${i.missingAltImages} image${i.missingAltImages === 1 ? '' : 's'} missing alt text`,
      })
    }

    if (i.h1Count !== undefined) {
      if (i.h1Count > 1) {
        issues.push({
          code: 'multiple_h1',
          severity: 'warning',
          message: `Multiple H1 headings (${i.h1Count}) — keep one main heading per page`,
        })
      } else if (i.isCanvas && i.h1Count === 0) {
        issues.push({
          code: 'missing_h1',
          severity: 'info',
          message: 'No H1 heading found on this Canvas page',
        })
      }
    }

    if (i.wordCount !== undefined && i.path !== '/') {
      const minWords = i.typeSlug === 'post' ? POST_MIN_WORDS : PAGE_MIN_WORDS
      if (i.wordCount < minWords) {
        issues.push({
          code: 'thin_content',
          severity: 'warning',
          message: `Thin content (${i.wordCount} word${i.wordCount === 1 ? '' : 's'}; aim for at least ${minWords})`,
        })
      }
    }

    if (i.slug) {
      const slugProblems: string[] = []
      if (i.slug.length > SLUG_MAX) slugProblems.push(`long (${i.slug.length} chars; keep under ${SLUG_MAX})`)
      if (i.slug.includes('_')) slugProblems.push('uses underscores instead of hyphens')
      if (/[A-Z]/.test(i.slug)) slugProblems.push('contains uppercase letters')
      if (slugProblems.length) {
        issues.push({
          code: 'slug_issue',
          severity: 'info',
          message: `Slug ${slugProblems.join(', ')}`,
        })
      }
    }

    if (opts.largeImageSizes?.size) {
      const refs = new Set<string>(i.imageUrls ?? [])
      if (i.ogImage) refs.add(i.ogImage)
      const large: number[] = []
      for (const url of refs) {
        const bytes = opts.largeImageSizes.get(url)
        if (bytes && bytes > LARGE_IMAGE_BYTES) large.push(bytes)
      }
      if (large.length) {
        const biggestMb = (Math.max(...large) / (1024 * 1024)).toFixed(1)
        issues.push({
          code: 'oversized_image',
          severity: 'warning',
          message: `${large.length} large image${large.length === 1 ? '' : 's'} (up to ${biggestMb} MB) — compress or resize for faster loads`,
        })
      }
    }

    const kw = i.focusKeyword?.trim().toLowerCase()
    if (kw) {
      const missing: string[] = []
      if (!effectiveTitle.toLowerCase().includes(kw)) missing.push('title')
      if (!desc.toLowerCase().includes(kw)) missing.push('description')
      const slugForKw = (i.slug ?? i.path).toLowerCase().replace(/[-_/]+/g, ' ')
      if (!slugForKw.includes(kw)) missing.push('slug')
      if (i.bodyText !== undefined && !i.bodyText.toLowerCase().includes(kw)) missing.push('body text')
      if (missing.length) {
        issues.push({
          code: 'focus_keyword_missing',
          severity: 'warning',
          message: `Focus keyword "${i.focusKeyword!.trim()}" missing from ${missing.join(', ')}`,
        })
      }
    }

    if (opts.validPaths && i.path !== '/' && i.typeSlug === 'page' && !inboundPaths.has(i.path.toLowerCase())) {
      issues.push({
        code: 'orphan_page',
        severity: 'info',
        message: 'Orphan page — no navigation menu or other page links here',
      })
    }

    return { ...i, issues }
  })

  const site: SiteCheck[] = []
  if (seo.noindex) site.push({ id: 'noindex', severity: 'error', message: 'The whole site is hidden from search engines (Global defaults → Search engine indexing).' })
  // A site still on its workers.dev (or local) address is listed under that address, and
  // moving later means every result has to move with it.
  const domain = (opts.siteDomain ?? '').toLowerCase()
  if (domain && isPreviewAddress(domain) && !(seo.canonicalUrl && !isPreviewAddress(hostOf(seo.canonicalUrl)))) {
    site.push({ id: 'domain', severity: 'warning', message: `Your site's address is ${domain}, a preview address. Search engines will list your pages there. Add your own domain in Cloudflare and sign in to the admin on it, so it becomes the site's address before you're listed.` })
  }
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

  if (opts.outboundLinks?.size) {
    const waiting = [...opts.outboundLinks.values()].filter(s => !s.checked).length
    const broken = [...opts.outboundLinks.values()].filter(s => s.broken).length
    site.push({
      id: 'outbound_links',
      severity: broken ? 'warning' : 'ok',
      message: `${opts.outboundLinks.size} link${opts.outboundLinks.size === 1 ? '' : 's'} to other websites, checked in the background about once a week${broken ? `; ${broken} not working (see the pages below)` : ''}.${waiting ? ` ${waiting} haven't been checked yet: look again in a few hours.` : ''}`,
    })
  }

  if (opts.truncated) {
    site.push({
      id: 'link_checks',
      severity: 'info',
      message: `This site has more published pages than one audit can read, so only the newest ${results.length} were checked, and the broken-link, orphan-page and menu-link checks were skipped (they need every page to tell a broken link from a page that wasn't read).`,
    })
  }

  const withIssues = results.filter(r => r.issues.some(x => x.severity !== 'info'))
  const counts: Partial<Record<AuditIssueCode, number>> = {}
  for (const r of results) {
    for (const x of r.issues) counts[x.code] = (counts[x.code] ?? 0) + 1
  }

  return {
    summary: { total: results.length, indexed: indexed.length, withIssues: withIssues.length, counts, truncated: opts.truncated },
    site,
    // Only what the Audit tab shows: the inputs (page text, link and image lists) are for
    // the checks above and ran to megabytes on a big site.
    items: results
      .filter(r => r.issues.length > 0)
      .map(r => ({ id: r.id, title: r.title, path: r.path, typeName: r.typeName, issues: r.issues })),
  }
}
