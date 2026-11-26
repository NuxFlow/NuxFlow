// Parses a WordPress WXR (eXtended RSS) export into the shapes the WordPress import needs.
// Runs in the browser: the admin import page parses the file client-side and sends it to
// the server in small batches (see server/api/v1/import/wordpress/), so no request ever
// holds a whole export — a big one used to exceed the Worker's memory and D1's
// per-request query limit. Pure/dependency-free, so it's also directly unit testable —
// see tests/unit/wordpress-import.test.ts.
import { ulid } from 'ulid'
import { decodeHtmlEntities, stripHtmlToPlainText } from './html-text'
import { slugify } from './slug'

export interface WpAuthor {
  login: string
  email: string
  displayName: string
}

export interface WpComment {
  id: string
  parentId: string | null
  author: string
  authorEmail: string
  date: string | null
  content: string
  status: 'approved' | 'pending' | 'spam' | 'trash'
}

export interface WpSeoMeta {
  seoTitle?: string
  seoDescription?: string
  focusKeyword?: string
  canonicalUrl?: string
  socialImage?: string
  metaRobots?: string
}

export interface WpItem {
  postId: string | null
  parentId: string | null
  link: string | null
  authorLogin: string | null
  title: string
  slug: string
  status: 'published' | 'draft' | 'scheduled' | 'review'
  visibility: 'public' | 'members' | 'password'
  password: string | null
  postType: string
  content: string
  excerpt: string
  publishedAt: string | null
  categories: string[]
  tags: string[]
  featuredImageId: string | null
  seo: WpSeoMeta
  customFields: Record<string, string | number>
  comments: WpComment[]
}

export interface WpAttachment {
  title: string
  slug: string
  url: string
  postId: string | null
  altText?: string | null
  caption?: string | null
}

export interface WpCategory {
  name: string
  parentSlug: string | null
  description?: string | null
}

export interface WpMenu {
  slug: string
  name: string
}

export interface WpMenuItem {
  id: string
  menuSlug: string
  title: string
  parentId: string | null
  order: number
  type: 'post_type' | 'custom' | 'taxonomy' | string
  objectId: string | null
  url: string | null
  newTab: boolean
}

export interface ParsedWxr {
  items: WpItem[]
  attachments: WpAttachment[]
  categories: Map<string, WpCategory>
  tags: Map<string, string>
  tagDescriptions: Map<string, string>
  authors: Map<string, WpAuthor>
  menus: WpMenu[]
  menuItems: WpMenuItem[]
}

// WordPress internal/system post types that are never user-facing content.
const INTERNAL_POST_TYPES = new Set([
  'attachment',
  'revision',
  'nav_menu_item',
  'custom_css',
  'customize_changeset',
  'oembed_cache',
  'user_request',
  'wp_block',
  'wp_template',
  'wp_template_part',
  'wp_global_styles',
  'wp_navigation',
  'wp_font_family',
  'wp_font_face',
  'acf-field',
  'acf-field-group',
  'wpcf7_contact_form',
  'shop_order',
  'shop_order_refund',
  'shop_coupon',
  'product',
  'product_variation',
])

const PHP_SERIALIZED_RE = /^(?:[aOsidb]:\d+:|N;)/

// wp:post_date_gmt is "YYYY-MM-DD HH:MM:SS" (space-separated, implicitly UTC) — every
// other timestamp in this app is a real ISO 8601 string (see `new Date().toISOString()`
// throughout), and content_items rows get compared/sorted as plain text, so a raw WP-style
// string would silently sort and parse inconsistently next to native content.
export function wpDateToIso(gmtDate: string | null): string | null {
  if (!gmtDate || gmtDate === '0000-00-00 00:00:00') return null
  const d = new Date(`${gmtDate.replace(' ', 'T')}Z`)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

// cdataOrTag is called several times per item during WXR parsing; caching the compiled
// regex per tag name avoids recompiling the same pattern on every call across every item.
const cdataOrTagRegexCache = new Map<string, { cdataRe: RegExp; plainRe: RegExp }>()

function cdataOrTag(block: string, tag: string): string | null {
  let pair = cdataOrTagRegexCache.get(tag)
  if (!pair) {
    pair = {
      cdataRe: new RegExp(`<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\\/${tag}>`),
      plainRe: new RegExp(`<${tag}[^>]*>([^<]*)<\\/${tag}>`),
    }
    cdataOrTagRegexCache.set(tag, pair)
  }
  const cm = block.match(pair.cdataRe)
  if (cm) return cm[1]!.trim()
  const pm = block.match(pair.plainRe)
  return pm ? pm[1]!.trim() : null
}

function slugForTitle(title: string): string {
  return slugify(title) || ulid().toLowerCase()
}

const POSTMETA_RE = /<wp:postmeta>([\s\S]*?)<\/wp:postmeta>/g
function parsePostMeta(block: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const m of block.matchAll(POSTMETA_RE)) {
    const inner = m[1]!
    const key = cdataOrTag(inner, 'wp:meta_key')
    const val = cdataOrTag(inner, 'wp:meta_value')
    if (key && val !== null) map.set(key, val)
  }
  return map
}

function extractSeoMeta(meta: Map<string, string>): WpSeoMeta {
  const seo: WpSeoMeta = {}
  const title = meta.get('_yoast_wpseo_title') || meta.get('rank_math_title')
  if (title) seo.seoTitle = decodeHtmlEntities(title).slice(0, 200)
  const desc = meta.get('_yoast_wpseo_metadesc') || meta.get('rank_math_description')
  if (desc) seo.seoDescription = decodeHtmlEntities(desc).slice(0, 500)
  const kw = meta.get('_yoast_wpseo_focuskw') || meta.get('rank_math_focus_keyword')
  if (kw) seo.focusKeyword = decodeHtmlEntities(kw.split(',')[0]!.trim()).slice(0, 200)
  const canonical = meta.get('_yoast_wpseo_canonical') || meta.get('rank_math_canonical_url')
  if (canonical && /^https?:\/\//i.test(canonical)) seo.canonicalUrl = canonical.slice(0, 500)
  const socialImg = meta.get('_yoast_wpseo_opengraph-image') || meta.get('rank_math_facebook_image')
  if (socialImg && /^https?:\/\//i.test(socialImg)) seo.socialImage = socialImg.slice(0, 2048)

  // Robots directives (Yoast stores 1/2 flags; RankMath stores a serialized array or CSV)
  const yoastNoindex = meta.get('_yoast_wpseo_meta-robots-noindex') === '1'
  const yoastNofollow = meta.get('_yoast_wpseo_meta-robots-nofollow') === '1'
  const rmRobots = meta.get('rank_math_robots') ?? ''
  const noindex = yoastNoindex || rmRobots.includes('noindex')
  const nofollow = yoastNofollow || rmRobots.includes('nofollow')
  if (noindex && nofollow) seo.metaRobots = 'noindex,nofollow'
  else if (noindex) seo.metaRobots = 'noindex,follow'
  else if (nofollow) seo.metaRobots = 'index,nofollow'

  return seo
}

function extractCustomFields(meta: Map<string, string>): Record<string, string | number> {
  const fields: Record<string, string | number> = {}
  for (const [k, rawVal] of meta) {
    if (k.startsWith('_') || k.startsWith('rank_math_') || k.startsWith('yoast_')) continue
    const val = rawVal.trim()
    if (!val || val.length > 2000 || PHP_SERIALIZED_RE.test(val)) continue
    const key = slugify(k).replace(/-/g, '_').slice(0, 60)
    if (!key) continue
    const num = Number(val)
    fields[key] = val !== '' && Number.isFinite(num) && /^-?\d+(?:\.\d+)?$/.test(val)
      ? num
      : decodeHtmlEntities(val)
  }
  return fields
}

const COMMENT_RE = /<wp:comment>([\s\S]*?)<\/wp:comment>/g
function parseComments(block: string): WpComment[] {
  const out: WpComment[] = []
  for (const m of block.matchAll(COMMENT_RE)) {
    const inner = m[1]!
    const type = (cdataOrTag(inner, 'wp:comment_type') ?? '').toLowerCase()
    if (type === 'pingback' || type === 'trackback') continue
    const id = cdataOrTag(inner, 'wp:comment_id') ?? ulid()
    const rawParent = cdataOrTag(inner, 'wp:comment_parent')
    const parentId = rawParent && rawParent !== '0' ? rawParent : null
    const author = decodeHtmlEntities(cdataOrTag(inner, 'wp:comment_author') ?? 'Anonymous')
    const authorEmail = cdataOrTag(inner, 'wp:comment_author_email') ?? ''
    const date = wpDateToIso(cdataOrTag(inner, 'wp:comment_date_gmt'))
    const content = stripHtmlToPlainText(cdataOrTag(inner, 'wp:comment_content') ?? '').trim()
    if (!content) continue
    const rawApproved = (cdataOrTag(inner, 'wp:comment_approved') ?? '1').toLowerCase()
    const status: WpComment['status'] = rawApproved === '1' || rawApproved === 'approve'
      ? 'approved'
      : rawApproved === 'spam'
        ? 'spam'
        : rawApproved === 'trash' || rawApproved === 'post-trashed'
          ? 'trash'
          : 'pending'
    out.push({ id, parentId, author, authorEmail, date, content, status })
  }
  return out
}

export function parseWxr(xml: string): ParsedWxr {
  const items: WpItem[] = []
  const attachments: WpAttachment[] = []
  const categories = new Map<string, WpCategory>()
  const tags = new Map<string, string>()
  const tagDescriptions = new Map<string, string>()
  const authors = new Map<string, WpAuthor>()
  const menus: WpMenu[] = []
  const menuItems: WpMenuItem[] = []

  // Authors
  const authorRegex = /<wp:author>([\s\S]*?)<\/wp:author>/g
  for (const m of xml.matchAll(authorRegex)) {
    const block = m[1]!
    const login = cdataOrTag(block, 'wp:author_login')
    if (!login) continue
    const email = cdataOrTag(block, 'wp:author_email') ?? ''
    const displayName = decodeHtmlEntities(cdataOrTag(block, 'wp:author_display_name') ?? login)
    authors.set(login, { login, email, displayName })
  }

  // Categories
  const catRegex = /<wp:category>([\s\S]*?)<\/wp:category>/g
  for (const m of xml.matchAll(catRegex)) {
    const block = m[1]!
    const nicename = cdataOrTag(block, 'wp:category_nicename')
    const name = cdataOrTag(block, 'wp:cat_name')
    if (!nicename || !name) continue
    const parentSlug = cdataOrTag(block, 'wp:category_parent')
    const desc = cdataOrTag(block, 'wp:category_description')
    categories.set(nicename, {
      name: decodeHtmlEntities(name),
      parentSlug: parentSlug || null,
      ...(desc ? { description: stripHtmlToPlainText(decodeHtmlEntities(desc)) } : {}),
    })
  }

  // Tags
  const tagRegex = /<wp:tag>([\s\S]*?)<\/wp:tag>/g
  for (const m of xml.matchAll(tagRegex)) {
    const block = m[1]!
    const slug = cdataOrTag(block, 'wp:tag_slug')
    const name = cdataOrTag(block, 'wp:tag_name')
    if (!slug || !name) continue
    tags.set(slug, decodeHtmlEntities(name))
    const desc = cdataOrTag(block, 'wp:tag_description')
    if (desc) tagDescriptions.set(slug, stripHtmlToPlainText(decodeHtmlEntities(desc)))
  }

  // Menus declared as <wp:term> with taxonomy === 'nav_menu'
  const wpTermRegex = /<wp:term>([\s\S]*?)<\/wp:term>/g
  for (const m of xml.matchAll(wpTermRegex)) {
    const block = m[1]!
    const taxonomy = cdataOrTag(block, 'wp:term_taxonomy')
    if (taxonomy !== 'nav_menu') continue
    const slug = cdataOrTag(block, 'wp:term_slug')
    const name = cdataOrTag(block, 'wp:term_name')
    if (slug && name) menus.push({ slug, name: decodeHtmlEntities(name) })
  }

  const itemRegex = /<item>([\s\S]*?)<\/item>/g
  for (const itemMatch of xml.matchAll(itemRegex)) {
    const block = itemMatch[1]!
    const postType = cdataOrTag(block, 'wp:post_type') ?? 'post'
    const meta = parsePostMeta(block)

    if (postType === 'attachment') {
      const title = cdataOrTag(block, 'title') ?? ''
      const slug = cdataOrTag(block, 'wp:post_name') ?? slugForTitle(title)
      const url = cdataOrTag(block, 'wp:attachment_url')
      const postId = cdataOrTag(block, 'wp:post_id')
      const altText = meta.get('_wp_attachment_image_alt') ? decodeHtmlEntities(meta.get('_wp_attachment_image_alt')!) : null
      const caption = stripHtmlToPlainText(cdataOrTag(block, 'excerpt:encoded') ?? '') || null
      if (url) attachments.push({
        title: decodeHtmlEntities(title),
        slug,
        url,
        postId,
        ...(altText ? { altText } : {}),
        ...(caption ? { caption } : {}),
      })
      continue
    }

    if (postType === 'nav_menu_item') {
      const id = cdataOrTag(block, 'wp:post_id') ?? ulid()
      const menuCat = /<category domain="nav_menu" nicename="([^"]+)"/.exec(block)
      const menuSlug = menuCat?.[1] ?? ''
      if (!menuSlug) continue
      const title = decodeHtmlEntities(cdataOrTag(block, 'title') ?? '')
      const rawParent = meta.get('_menu_item_menu_item_parent') ?? ''
      const parentId = rawParent && rawParent !== '0' ? rawParent : null
      const order = Number(cdataOrTag(block, 'wp:menu_order') ?? 0) || 0
      const type = meta.get('_menu_item_type') ?? 'custom'
      const objectId = meta.get('_menu_item_object_id') || null
      const url = meta.get('_menu_item_url') || null
      const newTab = meta.get('_menu_item_target') === '_blank'
      menuItems.push({ id, menuSlug, title, parentId, order, type, objectId, url, newTab })
      continue
    }

    if (INTERNAL_POST_TYPES.has(postType)) continue

    const title = cdataOrTag(block, 'title') ?? ''
    const slug = cdataOrTag(block, 'wp:post_name') ?? slugForTitle(title)
    const postId = cdataOrTag(block, 'wp:post_id')
    const rawParent = cdataOrTag(block, 'wp:post_parent')
    const parentId = rawParent && rawParent !== '0' ? rawParent : null
    const link = cdataOrTag(block, 'link')
    const authorLogin = cdataOrTag(block, 'dc:creator')
    const rawStatus = (cdataOrTag(block, 'wp:status') ?? 'draft').toLowerCase()
    const password = cdataOrTag(block, 'wp:post_password') || null
    const content = cdataOrTag(block, 'content:encoded') ?? ''
    const excerpt = cdataOrTag(block, 'excerpt:encoded') ?? ''
    const pubDate = cdataOrTag(block, 'wp:post_date_gmt') ?? null
    const isoDate = wpDateToIso(pubDate)

    // Preserve WordPress statuses & visibility cleanly
    let status: WpItem['status'] = 'draft'
    let visibility: WpItem['visibility'] = 'public'
    if (rawStatus === 'publish') {
      status = 'published'
    } else if (rawStatus === 'future') {
      status = isoDate ? 'scheduled' : 'draft'
    } else if (rawStatus === 'pending') {
      status = 'review'
    } else if (rawStatus === 'private') {
      status = 'published'
      visibility = 'members'
    }
    if (password) {
      visibility = 'password'
    }

    const itemCats: string[] = []
    const itemTags: string[] = []
    const termRegex = /<category domain="(category|post_tag)" nicename="([^"]+)">(?:<!\[CDATA\[([\s\S]*?)\]\]>|([^<]*))<\/category>/g
    for (const tm of block.matchAll(termRegex)) {
      const nicename = tm[2]!
      const name = decodeHtmlEntities((tm[3] ?? tm[4] ?? '').trim()) || nicename
      if (tm[1] === 'category') {
        itemCats.push(nicename)
        if (!categories.has(nicename)) categories.set(nicename, { name, parentSlug: null })
      } else {
        itemTags.push(nicename)
        if (!tags.has(nicename)) tags.set(nicename, name)
      }
    }

    const featuredImageId = meta.get('_thumbnail_id')?.trim() || null
    const seo = extractSeoMeta(meta)
    const customFields = extractCustomFields(meta)
    const comments = parseComments(block)

    items.push({
      postId,
      parentId,
      link,
      authorLogin,
      title: decodeHtmlEntities(title),
      slug,
      status,
      visibility,
      password,
      postType,
      content,
      excerpt: stripHtmlToPlainText(excerpt),
      publishedAt: isoDate,
      categories: itemCats,
      tags: itemTags,
      featuredImageId,
      seo,
      customFields,
      comments,
    })
  }

  return { items, attachments, categories, tags, tagDescriptions, authors, menus, menuItems }
}

// Swaps every URL in `html` that has an entry in `urlMap`, in one pass. Looping over the map
// with replaceAll() scanned each post once per imported image — posts × images full scans,
// tens of seconds of CPU for a few hundred posts with a large media library.
const URL_TOKEN_RE = /https?:\/\/[^\s"'<>]+/g
const TRAILING_PUNCTUATION_RE = /[.,;:!?)]+$/
export function replaceKnownUrls(html: string, urlMap: Map<string, string>): string {
  if (urlMap.size === 0) return html
  const lookup = (url: string): string | undefined => {
    const direct = urlMap.get(url)
    if (direct !== undefined) return direct
    // A resized variant (`a.jpg?w=300`, as Jetpack writes them) points at the same file —
    // the old replaceAll() loop rewrote these too, since it matched the URL as a prefix.
    const q = url.indexOf('?')
    const base = q === -1 ? undefined : urlMap.get(url.slice(0, q))
    return base === undefined ? undefined : base + url.slice(q)
  }
  return html.replace(URL_TOKEN_RE, (token) => {
    const found = lookup(token)
    if (found !== undefined) return found
    // A URL at the end of a sentence or inside parentheses picks up the punctuation.
    const trailing = TRAILING_PUNCTUATION_RE.exec(token)?.[0]
    if (!trailing) return token
    const trimmed = lookup(token.slice(0, -trailing.length))
    return trimmed === undefined ? token : trimmed + trailing
  })
}
