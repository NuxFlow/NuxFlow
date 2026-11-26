import { slugify } from './slug'

/**
 * Pure, edge-safe parsers for importing content from Ghost (JSON), Markdown (.md with YAML
 * frontmatter), CSV (generic or Substack posts.csv), and Medium / Substack HTML exports.
 * Output feeds straight into the existing batched /api/v1/import/wordpress/* endpoints.
 */

export interface ImportedContentItem {
  slug: string
  title: string
  status: 'published' | 'draft' | 'scheduled'
  postType: string
  content: string
  excerpt: string
  publishedAt: string | null
  ogImage: string | null
  seoTitle?: string | null
  seoDescription?: string | null
  tags: string[]
  categories: string[]
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function normalizeDate(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const ms = Date.parse(raw.trim())
  return Number.isNaN(ms) ? null : new Date(ms).toISOString()
}

function normalizeStatus(raw: unknown, isDraft?: boolean): 'published' | 'draft' | 'scheduled' {
  if (isDraft === true) return 'draft'
  const s = String(raw ?? '').trim().toLowerCase()
  if (s === 'published' || s === 'publish' || s === 'live' || s === 'true' || s === '1') return 'published'
  if (s === 'scheduled' || s === 'future') return 'scheduled'
  return 'draft'
}

// ── Ghost JSON export ────────────────────────────────────────────────────────

interface GhostPost {
  id?: string
  title?: string
  slug?: string
  html?: string | null
  plaintext?: string | null
  custom_excerpt?: string | null
  feature_image?: string | null
  status?: string
  type?: string
  published_at?: string | null
  meta_title?: string | null
  meta_description?: string | null
}

interface GhostTag {
  id?: string
  name?: string
  slug?: string
}

interface GhostPostTag {
  post_id?: string
  tag_id?: string
}

export function parseGhostExport(jsonText: string): ImportedContentItem[] {
  let root: unknown
  try {
    root = JSON.parse(jsonText)
  }
  catch {
    throw new Error('Could not parse Ghost export — make sure you selected the .json file from Ghost Settings → Labs → Export.')
  }
  const r = root as { db?: Array<{ data?: Record<string, unknown> }>; data?: Record<string, unknown> }
  const data = r?.db?.[0]?.data ?? r?.data
  if (!data || !Array.isArray(data.posts)) {
    throw new Error('No posts array found in this Ghost export JSON.')
  }

  const tags = Array.isArray(data.tags) ? (data.tags as GhostTag[]) : []
  const postsTags = Array.isArray(data.posts_tags) ? (data.posts_tags as GhostPostTag[]) : []
  const tagNameById = new Map<string, string>()
  for (const t of tags) {
    if (t.id && t.name && !t.name.startsWith('#')) tagNameById.set(String(t.id), t.name.trim())
  }
  const tagsByPostId = new Map<string, string[]>()
  for (const pt of postsTags) {
    if (!pt.post_id || !pt.tag_id) continue
    const tagName = tagNameById.get(String(pt.tag_id))
    if (!tagName) continue
    const list = tagsByPostId.get(String(pt.post_id)) ?? []
    if (!list.includes(tagName)) list.push(tagName)
    tagsByPostId.set(String(pt.post_id), list)
  }

  const items: ImportedContentItem[] = []
  for (const p of data.posts as GhostPost[]) {
    const title = (p.title ?? '').trim() || '(Untitled)'
    const slug = slugify(p.slug || title) || `post-${items.length + 1}`
    const html = (p.html && p.html.trim())
      ? p.html
      : (p.plaintext ? `<p>${escapeHtml(p.plaintext).replace(/\n{2,}/g, '</p><p>').replace(/\n/g, '<br>')}</p>` : '')
    items.push({
      slug,
      title,
      status: normalizeStatus(p.status),
      postType: p.type === 'page' ? 'page' : 'post',
      content: html,
      excerpt: (p.custom_excerpt ?? '').trim(),
      publishedAt: normalizeDate(p.published_at),
      ogImage: p.feature_image?.trim() || null,
      seoTitle: p.meta_title?.trim() || null,
      seoDescription: p.meta_description?.trim() || null,
      tags: p.id ? (tagsByPostId.get(String(p.id)) ?? []) : [],
      categories: [],
    })
  }
  return items
}

// ── Markdown with YAML frontmatter ───────────────────────────────────────────

function renderInlineMarkdown(text: string): string {
  let out = escapeHtml(text)
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img src="$2" alt="$1" />')
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>')
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>')
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>')
  out = out.replace(/_([^_]+)_/g, '<em>$1</em>')
  return out
}

export function markdownToHtml(md: string): string {
  const lines = md.replace(/\r\n?/g, '\n').split('\n')
  const blocks: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]!
    if (!line.trim()) {
      i++
      continue
    }

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) {
        codeLines.push(lines[i]!)
        i++
      }
      if (i < lines.length) i++
      blocks.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
      continue
    }

    // Heading
    const heading = line.match(/^(#{1,6})\s+(\S.*)$/)
    if (heading) {
      const level = heading[1]!.length
      blocks.push(`<h${level}>${renderInlineMarkdown(heading[2]!.trim())}</h${level}>`)
      i++
      continue
    }

    // Horizontal rule
    if (/^(?:---|\*\*\*|___)\s*$/.test(line.trim())) {
      blocks.push('<hr />')
      i++
      continue
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^>\s?/, ''))
        i++
      }
      blocks.push(`<blockquote><p>${renderInlineMarkdown(quoteLines.join(' '))}</p></blockquote>`)
      continue
    }

    // Unordered list
    if (/^[-*+]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^[-*+]\s+/.test(lines[i]!)) {
        items.push(`<li>${renderInlineMarkdown(lines[i]!.replace(/^[-*+]\s+/, '').trim())}</li>`)
        i++
      }
      blocks.push(`<ul>${items.join('')}</ul>`)
      continue
    }

    // Ordered list
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i]!)) {
        items.push(`<li>${renderInlineMarkdown(lines[i]!.replace(/^\d+\.\s+/, '').trim())}</li>`)
        i++
      }
      blocks.push(`<ol>${items.join('')}</ol>`)
      continue
    }

    // Paragraph
    const paraLines: string[] = []
    while (
      i < lines.length
      && lines[i]!.trim() !== ''
      && !/^(?:#{1,6}\s|```|>|[-*+]\s|\d+\.\s|---\s*$|\*\*\*\s*$)/.test(lines[i]!)
    ) {
      paraLines.push(lines[i]!.trim())
      i++
    }
    blocks.push(`<p>${renderInlineMarkdown(paraLines.join(' '))}</p>`)
  }

  return blocks.join('\n')
}

function parseFrontmatter(raw: string): { meta: Record<string, string | string[]>; body: string } {
  const normalized = raw.replace(/\r\n?/g, '\n')
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
  if (!match) return { meta: {}, body: normalized }

  const meta: Record<string, string | string[]> = {}
  const lines = match[1]!.split('\n')
  let currentListKey: string | null = null

  for (const line of lines) {
    const listItem = line.match(/^\s*-\s+(\S.*)$/)
    if (listItem && currentListKey) {
      const existing = meta[currentListKey]
      const arr = Array.isArray(existing) ? existing : []
      arr.push(listItem[1]!.trim().replace(/^['"]|['"]$/g, ''))
      meta[currentListKey] = arr
      continue
    }
    currentListKey = null
    const kv = line.match(/^([\w-]+)\s*:\s*(\S.*)?$/)
    if (!kv) continue
    const key = kv[1]!.toLowerCase()
    const val = (kv[2] ?? '').trim()
    if (!val) {
      currentListKey = key
      meta[key] = []
    }
    else if (val.startsWith('[') && val.endsWith(']')) {
      meta[key] = val.slice(1, -1).split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
    }
    else {
      meta[key] = val.replace(/^['"]|['"]$/g, '')
    }
  }
  return { meta, body: match[2] ?? '' }
}

function metaString(meta: Record<string, string | string[]>, ...keys: string[]): string {
  for (const k of keys) {
    const v = meta[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

function metaList(meta: Record<string, string | string[]>, ...keys: string[]): string[] {
  for (const k of keys) {
    const v = meta[k]
    if (Array.isArray(v)) return v.filter(Boolean)
    if (typeof v === 'string' && v.trim()) return v.split(/[,;]/).map(s => s.trim()).filter(Boolean)
  }
  return []
}

export function parseMarkdownFile(filename: string, rawText: string): ImportedContentItem {
  const { meta, body } = parseFrontmatter(rawText)
  const baseName = filename.replace(/\.[^.]+$/, '').replace(/^\d{4}-\d{2}-\d{2}-/, '')
  const firstHeading = body.match(/^#\s+(\S.*)$/m)?.[1]?.trim()
  const title = metaString(meta, 'title') || firstHeading || baseName || '(Untitled)'
  const slug = slugify(metaString(meta, 'slug') || baseName || title) || 'imported-post'
  const draftFlag = metaString(meta, 'draft').toLowerCase() === 'true'
  const status = metaString(meta, 'status')
    ? normalizeStatus(metaString(meta, 'status'), draftFlag)
    : (draftFlag ? 'draft' : 'published')

  return {
    slug,
    title,
    status,
    postType: metaString(meta, 'type', 'posttype', 'post_type') || 'post',
    content: markdownToHtml(body),
    excerpt: metaString(meta, 'excerpt', 'description', 'summary'),
    publishedAt: normalizeDate(metaString(meta, 'date', 'publishedat', 'published_at', 'published')),
    ogImage: metaString(meta, 'ogimage', 'og_image', 'image', 'cover') || null,
    seoTitle: metaString(meta, 'seotitle', 'seo_title') || null,
    seoDescription: metaString(meta, 'seodescription', 'seo_description') || null,
    tags: metaList(meta, 'tags', 'tag'),
    categories: metaList(meta, 'categories', 'category'),
  }
}

// ── CSV (generic & Substack posts.csv) ───────────────────────────────────────

export function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  const text = csvText.replace(/^\uFEFF/, '')

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        }
        else {
          inQuotes = false
        }
      }
      else {
        field += ch
      }
    }
    else if (ch === '"') {
      inQuotes = true
    }
    else if (ch === ',') {
      row.push(field)
      field = ''
    }
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      if (row.some(c => c.trim() !== '')) rows.push(row)
      row = []
      field = ''
    }
    else {
      field += ch
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    if (row.some(c => c.trim() !== '')) rows.push(row)
  }
  return rows
}

export function parseCsvImport(csvText: string): ImportedContentItem[] {
  const rows = parseCsvRows(csvText)
  if (rows.length < 2) {
    throw new Error('CSV must include a header row and at least one data row.')
  }
  const headers = rows[0]!.map(h => h.trim().toLowerCase().replace(/\s+/g, '_'))
  const idx = (...names: string[]) => {
    for (const n of names) {
      const pos = headers.indexOf(n)
      if (pos !== -1) return pos
    }
    return -1
  }

  const titleCol = idx('title', 'name', 'headline')
  const slugCol = idx('slug', 'post_id', 'url_slug')
  const contentCol = idx('content', 'body', 'html', 'body_html', 'markdown')
  const excerptCol = idx('excerpt', 'subtitle', 'summary', 'description')
  const statusCol = idx('status', 'is_published', 'published')
  const typeCol = idx('type', 'post_type', 'content_type')
  const dateCol = idx('published_at', 'post_date', 'date', 'created_at')
  const tagsCol = idx('tags', 'tag')
  const catsCol = idx('categories', 'category')
  const imageCol = idx('og_image', 'image', 'feature_image', 'cover')
  const seoTitleCol = idx('seo_title', 'meta_title')
  const seoDescCol = idx('seo_description', 'meta_description')

  if (titleCol === -1 && slugCol === -1) {
    throw new Error('CSV must contain a "title" (or "name" / "slug") column.')
  }

  const cell = (r: string[], c: number) => (c >= 0 ? (r[c] ?? '').trim() : '')
  const items: ImportedContentItem[] = []

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i]!
    const title = cell(r, titleCol) || cell(r, slugCol) || `Row ${i}`
    const rawSlug = cell(r, slugCol).replace(/^\d+\./, '')
    const slug = slugify(rawSlug || title) || `item-${i}`
    const rawBody = cell(r, contentCol)
    const content = rawBody && !/<[a-z][\s\S]*>/i.test(rawBody) ? markdownToHtml(rawBody) : rawBody
    const rawType = cell(r, typeCol).toLowerCase()
    const postType = rawType === 'page' ? 'page' : (rawType && rawType !== 'newsletter' ? slugify(rawType) || 'post' : 'post')

    items.push({
      slug,
      title,
      status: statusCol >= 0 ? normalizeStatus(cell(r, statusCol)) : 'published',
      postType,
      content,
      excerpt: cell(r, excerptCol),
      publishedAt: normalizeDate(cell(r, dateCol)),
      ogImage: cell(r, imageCol) || null,
      seoTitle: cell(r, seoTitleCol) || null,
      seoDescription: cell(r, seoDescCol) || null,
      tags: cell(r, tagsCol) ? cell(r, tagsCol).split(/[,;]/).map(s => s.trim()).filter(Boolean) : [],
      categories: cell(r, catsCol) ? cell(r, catsCol).split(/[,;]/).map(s => s.trim()).filter(Boolean) : [],
    })
  }
  return items
}

// ── Medium & Substack HTML exports ───────────────────────────────────────────

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

export function parseMediumOrSubstackHtml(filename: string, htmlText: string): ImportedContentItem {
  const baseName = filename.replace(/\.[^.]+$/, '').replace(/^\d{4}-\d{2}-\d{2}_/, '').replace(/^\d+\./, '')

  const h1Match = htmlText.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)
  const titleTagMatch = htmlText.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  const title = stripTags(h1Match?.[1] ?? titleTagMatch?.[1] ?? '') || baseName || '(Untitled)'

  // Medium puts article body in <section ... class="e-content"> or <article>; Substack uses <body>
  const eContent = htmlText.match(/<section[^>]*class="[^"]*e-content[^"]*"[^>]*>([\s\S]*?)<\/section>/i)
  const article = htmlText.match(/<article[^>]*>([\s\S]*?)<\/article>/i)
  const body = htmlText.match(/<body[^>]*>([\s\S]*?)<\/body>/i)
  const content = (eContent?.[1] ?? article?.[1] ?? body?.[1] ?? htmlText).trim()

  const summary = htmlText.match(/<section[^>]*class="[^"]*p-summary[^"]*"[^>]*>([\s\S]*?)<\/section>/i)
  const metaDesc = htmlText.match(/<meta[^>]*name=["']description["'][^>]*content=["']([^"']+)["']/i)
  const excerpt = stripTags(summary?.[1] ?? metaDesc?.[1] ?? '')

  const timeMatch = htmlText.match(/<time[^>]*datetime=["']([^"']+)["']/i)
  const publishedAt = normalizeDate(timeMatch?.[1])

  const imgMatch = content.match(/<img[^>]*src=["'](https?:\/\/[^"']+)["']/i)
  const isDraft = /draft/i.test(filename) && !publishedAt

  return {
    slug: slugify(baseName || title) || 'imported-post',
    title,
    status: isDraft ? 'draft' : 'published',
    postType: 'post',
    content,
    excerpt,
    publishedAt,
    ogImage: imgMatch?.[1] ?? null,
    tags: [],
    categories: [],
  }
}
