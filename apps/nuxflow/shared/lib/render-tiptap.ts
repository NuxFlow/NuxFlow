// TipTap/ProseMirror JSON → HTML. The one renderer for stored prose content: public pages
// (NuxBlock.vue), the editor's readability input, and the RSS/Atom feeds all use it, so
// they can't drift apart on what's escaped or which nodes render.

import { parseDirectVideoUrl, parseVideoUrl, videoEmbedUrl, videoWatchUrl } from '@nuxflow/canvas/video'
import { clampEmbedHeight, isSafeEmbedUrl, VALID_IMAGE_ALIGNS, VALID_IMAGE_SIZES, VALID_TEXT_ALIGNMENTS } from './editor-helpers'
import type { ImageAlign, ImageSize, TextAlignment } from './editor-helpers'
import { escapeHtml } from './html-text'
import { headingId, nodeText } from './post-outline'
import { publicText } from './public-text'

/** A TipTap/ProseMirror JSON node, as stored in content. */
export interface TipTapNode {
  type: string
  attrs?: Record<string, unknown>
  content?: TipTapNode[]
  marks?: TipTapMark[]
  text?: string
}

interface TipTapMark {
  type: string
  attrs?: Record<string, unknown>
}

const esc = escapeHtml

/**
 * False for javascript:/vbscript:/data: URLs, which run code on click (link) or load (image).
 * Browsers strip every ASCII C0 control character (U+0000-U+001F) from a URL before reading
 * its scheme, so "\x01javascript:..." is the same as "javascript:..." — strip them first.
 */
export function isSafeLinkUrl(url: string): boolean {
  // eslint-disable-next-line no-control-regex -- stripping C0 controls is the point of this check
  return !/^(?:javascript|vbscript|data):/i.test(url.replace(/[\x00-\x1F]/g, '').trim())
}

/** The class a link gets when the author picks "Show as a button" (styled in main.css). */
export const LINK_BUTTON_CLASS = 'nux-button'

/** The rel words a stored link keeps; anything else in the stored value is dropped. */
export function linkRelTokens(rel: unknown): string[] {
  return typeof rel === 'string' ? rel.toLowerCase().split(/\s+/).filter(t => t === 'nofollow' || t === 'sponsored') : []
}

/** A link's rel attribute: noopener for a new tab, plus nofollow/sponsored when ticked. Null when empty. */
export function linkRel(opts: { newTab: boolean, nofollow: boolean, sponsored: boolean }): string | null {
  const words = [
    ...(opts.nofollow ? ['nofollow'] : []),
    ...(opts.sponsored ? ['sponsored'] : []),
    ...(opts.newTab ? ['noopener', 'noreferrer'] : []),
  ]
  return words.length ? words.join(' ') : null
}

// esc() only escapes HTML metacharacters; it doesn't stop a scheme that executes.
function escUrl(str: string): string {
  return isSafeLinkUrl(str) ? esc(str) : ''
}

// Allowlist for CSS color/font-family values written into an inline style="" attribute —
// esc() only escapes HTML metacharacters (& < > "), not CSS syntax, so an unescaped ";" lets
// an attacker append arbitrary trailing declarations (e.g. "red; position:fixed; inset:0").
const CSS_COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|rgba?\([\d\s,.]+\)|hsla?\([\d\s,.%]+\)|[a-zA-Z]{2,30})$/
const CSS_FONT_FAMILY_RE = /^[a-z0-9\s,'"-]{1,100}$/i

function safeCssColor(value: string): string {
  const trimmed = value.trim()
  return CSS_COLOR_RE.test(trimmed) ? trimmed : ''
}

function safeFontFamily(value: string): string {
  const trimmed = value.trim()
  return CSS_FONT_FAMILY_RE.test(trimmed) ? trimmed : ''
}

function spanAttrs(node: TipTapNode): string {
  const cs = Math.floor(Number(node.attrs?.colspan ?? 1))
  const rs = Math.floor(Number(node.attrs?.rowspan ?? 1))
  return (cs > 1 ? ` colspan="${cs}"` : '') + (rs > 1 ? ` rowspan="${rs}"` : '')
}

function children(node: TipTapNode): string {
  return (node.content ?? []).map(renderNode).join('')
}

function withMarks(text: string, marks: TipTapMark[]): string {
  return marks.reduce((acc, mark) => {
    switch (mark.type) {
      case 'bold': return `<strong>${acc}</strong>`
      case 'italic': return `<em>${acc}</em>`
      case 'code': return `<code>${acc}</code>`
      case 'strike': return `<s>${acc}</s>`
      case 'underline': return `<u>${acc}</u>`
      case 'superscript': return `<sup>${acc}</sup>`
      case 'subscript': return `<sub>${acc}</sub>`
      case 'link': {
        const href = escUrl(String(mark.attrs?.href ?? ''))
        const newTab = Boolean(mark.attrs?.target)
        const target = newTab ? ` target="${esc(String(mark.attrs!.target))}"` : ''
        const tokens = linkRelTokens(mark.attrs?.rel)
        const rel = linkRel({ newTab, nofollow: tokens.includes('nofollow'), sponsored: tokens.includes('sponsored') })
        const cls = mark.attrs?.class === LINK_BUTTON_CLASS ? ` class="${LINK_BUTTON_CLASS}"` : ''
        return `<a href="${href}"${target}${rel ? ` rel="${rel}"` : ''}${cls}>${acc}</a>`
      }
      case 'highlight': {
        const safeColor = mark.attrs?.color ? safeCssColor(String(mark.attrs.color)) : ''
        const color = safeColor ? ` style="background-color:${safeColor}"` : ''
        return `<mark${color}>${acc}</mark>`
      }
      case 'textStyle': {
        const safeColor = mark.attrs?.color ? safeCssColor(String(mark.attrs.color)) : ''
        const safeFamily = mark.attrs?.fontFamily ? safeFontFamily(String(mark.attrs.fontFamily)) : ''
        const color = safeColor ? `color:${safeColor};` : ''
        const family = safeFamily ? `font-family:${safeFamily};` : ''
        const style = color + family
        return style ? `<span style="${style}">${acc}</span>` : acc
      }
      default: return acc
    }
  }, text)
}

function textAlignAttr(node: TipTapNode): string {
  const align = String(node.attrs?.textAlign ?? '') as TextAlignment
  if (!align || align === 'left' || !VALID_TEXT_ALIGNMENTS.has(align)) return ''
  return ` style="text-align:${align}"`
}

function renderNode(node: TipTapNode): string {
  switch (node.type) {
    case 'doc':
      return children(node)

    case 'paragraph':
      return `<p${textAlignAttr(node)}>${children(node) || '<br>'}</p>`

    case 'heading': {
      const l = Math.min(Math.max(Number(node.attrs?.level ?? 1), 1), 6)
      // Same ids, in the same order, as postOutline() gives the table of contents.
      const id = headingIds ? ` id="${esc(headingId(nodeText(node).trim(), headingIds))}"` : ''
      return `<h${l}${id}${textAlignAttr(node)}>${children(node)}</h${l}>`
    }

    case 'text': {
      const escaped = esc(node.text ?? '')
      return node.marks?.length ? withMarks(escaped, node.marks) : escaped
    }

    case 'hardBreak':
      return '<br>'

    case 'horizontalRule':
      return '<hr>'

    case 'blockquote':
      return `<blockquote>${children(node)}</blockquote>`

    case 'bulletList':
      return `<ul>${children(node)}</ul>`

    case 'orderedList': {
      const start = Math.floor(Number(node.attrs?.start ?? 1))
      const attr = Number.isFinite(start) && start !== 1 ? ` start="${start}"` : ''
      return `<ol${attr}>${children(node)}</ol>`
    }

    case 'listItem':
      return `<li>${children(node)}</li>`

    case 'codeBlock': {
      const lang = node.attrs?.language
        ? ` class="language-${esc(String(node.attrs.language))}"`
        : ''
      const code = (node.content ?? []).map(n => esc(n.text ?? '')).join('')
      return `<pre><code${lang}>${code}</code></pre>`
    }

    case 'image': {
      const src = escUrl(String(node.attrs?.src ?? ''))
      const alt = node.attrs?.alt ? ` alt="${esc(String(node.attrs.alt))}"` : ''
      const title = node.attrs?.title ? ` title="${esc(String(node.attrs.title))}"` : ''
      const width = node.attrs?.width ? ` width="${esc(String(node.attrs.width))}"` : ''
      const height = node.attrs?.height ? ` height="${esc(String(node.attrs.height))}"` : ''
      const img = `<img src="${src}"${alt}${title}${width}${height} loading="lazy">`
      const caption = typeof node.attrs?.caption === 'string' ? node.attrs.caption.trim() : ''
      const rawSize = String(node.attrs?.size ?? '') as ImageSize
      const size: ImageSize = VALID_IMAGE_SIZES.has(rawSize) ? rawSize : 'full'
      const rawAlign = String(node.attrs?.align ?? '') as ImageAlign
      const align: ImageAlign = VALID_IMAGE_ALIGNS.has(rawAlign) ? rawAlign : 'center'
      if (!caption && size === 'full' && (!rawAlign || align === 'center')) {
        return img
      }
      const capHtml = caption ? `<figcaption>${esc(caption)}</figcaption>` : ''
      return `<figure class="nux-image nux-image--size-${size} nux-image--align-${align}">${img}${capHtml}</figure>`
    }

    case 'video':
      return renderVideo(node)

    case 'audio':
      return renderAudio(node)

    case 'embed':
      return renderEmbed(node)

    case 'table':
      return `<table>${children(node)}</table>`

    case 'tableBody':
      return `<tbody>${children(node)}</tbody>`

    case 'tableRow':
      return `<tr>${children(node)}</tr>`

    case 'tableCell': {
      return `<td${spanAttrs(node)}>${children(node)}</td>`
    }

    case 'tableHeader': {
      return `<th${spanAttrs(node)}>${children(node)}</th>`
    }

    case 'taskList':
      return `<ul class="nux-task-list">${children(node)}</ul>`

    case 'taskItem': {
      const checked = node.attrs?.checked ? ' checked' : ''
      return `<li class="nux-task-item"><label><input type="checkbox" disabled${checked}><span>${children(node)}</span></label></li>`
    }

    default:
      return children(node)
  }
}

const VIDEO_RATIO: Record<string, string> = { '16:9': '56.25%', '4:3': '75%', '1:1': '100%', '9:16': '177.78%' }

/**
 * Someone else's player or widget, before the visitor asks for it: a link to the content and
 * a line saying what pressing it does. NuxBlock.vue turns the press into the player (the
 * `data-nuxflow-embed` address); a feed reader, or a browser without scripts, follows the
 * link. Nothing is fetched from the other site until then (UK PECR, EU ePrivacy).
 */
function clickToLoad(opts: { embedUrl: string, linkUrl: string, name: string, action: string, title: string, size: string, sandbox?: boolean }): string {
  return `<div class="nux-click-load" style="${opts.size}" data-nuxflow-embed="${esc(opts.embedUrl)}" data-title="${esc(opts.title)}"${opts.sandbox ? ' data-sandbox' : ''}>`
    + `<p><a href="${esc(opts.linkUrl)}" target="_blank" rel="noopener noreferrer">${esc(opts.action)}</a></p>`
    + `<p class="nux-click-load-note">${esc(publicText(renderLocale, 'embedNotice', { name: opts.name }))}</p></div>`
}

/**
 * A video in a post (`video` node: url, caption, aspectRatio). YouTube and Vimeo load only
 * when the visitor presses play. A Cloudflare Stream video gets a player only when the public page
 * API marked it public (`privateVideo: false`); otherwise — private, or not marked, as in a
 * feed — a placeholder that NuxBlock.vue swaps for a signed player in the browser, with a
 * link for readers that don't run scripts.
 */
function renderVideo(node: TipTapNode): string {
  const ref = parseVideoUrl(node.attrs?.url)
  const direct = !ref ? parseDirectVideoUrl(node.attrs?.url) : null
  if (!ref && !direct) return ''
  const aspect = String(node.attrs?.aspectRatio ?? '16:9')
  const ratio = VIDEO_RATIO[aspect] ?? VIDEO_RATIO['16:9']
  const caption = typeof node.attrs?.caption === 'string' && node.attrs.caption.trim()
    ? `<figcaption>${esc(node.attrs.caption.trim())}</figcaption>`
    : ''
  const frame = `position:relative;padding-bottom:${ratio};height:0;overflow:hidden;border-radius:8px;background:#000`
  if (direct) {
    const inner = `<div class="nux-video-frame" style="${frame}"><video src="${esc(direct)}" controls preload="metadata" style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain"></video></div>`
    return `<figure class="nux-video">${inner}${caption}</figure>`
  }
  if (ref!.provider !== 'stream') {
    const inner = clickToLoad({
      embedUrl: videoEmbedUrl(ref!, { autoplay: true }),
      linkUrl: videoWatchUrl(ref!),
      name: ref!.provider === 'vimeo' ? 'Vimeo' : 'YouTube',
      action: publicText(renderLocale, 'playVideo'),
      title: String(node.attrs?.caption || 'Video'),
      size: `aspect-ratio:${VIDEO_RATIO[aspect] ? aspect.replace(':', '/') : '16/9'}`,
    })
    return `<figure class="nux-video">${inner}${caption}</figure>`
  }
  const inner = node.attrs?.privateVideo !== false
    ? `<div class="nux-video-frame" style="${frame}" data-nuxflow-video="${ref!.id}"><a href="${esc(videoWatchUrl(ref!))}" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#fff">Watch the video</a></div>`
    : `<div class="nux-video-frame" style="${frame}"><iframe src="${esc(videoEmbedUrl(ref!))}" title="${esc(String(node.attrs?.caption || 'Video'))}" style="position:absolute;inset:0;width:100%;height:100%;border:0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen loading="lazy"></iframe></div>`
  return `<figure class="nux-video">${inner}${caption}</figure>`
}

function renderAudio(node: TipTapNode): string {
  const src = escUrl(String(node.attrs?.src ?? '').trim())
  if (!src) return ''
  const title = typeof node.attrs?.title === 'string' && node.attrs.title.trim()
    ? `<div class="nux-audio-title">${esc(node.attrs.title.trim())}</div>`
    : ''
  const caption = typeof node.attrs?.caption === 'string' && node.attrs.caption.trim()
    ? `<figcaption>${esc(node.attrs.caption.trim())}</figcaption>`
    : ''
  return `<figure class="nux-audio">${title}<audio controls preload="metadata" src="${src}"></audio>${caption}</figure>`
}

function renderEmbed(node: TipTapNode): string {
  const url = String(node.attrs?.url ?? '').trim()
  if (!isSafeEmbedUrl(url)) return ''
  const height = clampEmbedHeight(node.attrs?.height)
  const title = typeof node.attrs?.title === 'string' && node.attrs.title.trim() ? node.attrs.title.trim() : ''
  const caption = title ? `<figcaption>${esc(title)}</figcaption>` : ''
  const inner = clickToLoad({
    embedUrl: url,
    linkUrl: url,
    name: new URL(url).hostname.replace(/^www\./, ''),
    action: publicText(renderLocale, 'showContent'),
    title: title || 'Embedded content',
    size: `height:${height}px`,
    sandbox: true,
  })
  return `<figure class="nux-embed">${inner}${caption}</figure>`
}

// Heading ids already given out in the document being rendered (one renderTipTap() call is
// one document; rendering is synchronous, so a module variable is safe).
let headingIds: Map<string, number> | null = null
// The language of NuxFlow's own words in it (the play button on a video), same reasoning.
let renderLocale: string | null | undefined

export function renderTipTap(doc: unknown, opts: { locale?: string | null } = {}): string {
  if (!doc || typeof doc !== 'object') return ''
  const outer = headingIds
  const outerLocale = renderLocale
  renderLocale = opts.locale
  headingIds = new Map()
  try {
    if (Array.isArray(doc)) return (doc as TipTapNode[]).map(renderNode).join('')
    return renderNode(doc as TipTapNode)
  }
  finally {
    headingIds = outer
    renderLocale = outerLocale
  }
}
