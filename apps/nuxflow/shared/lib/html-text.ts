// Small, dependency-free HTML text helpers shared by the server (html-to-tiptap.ts) and the
// browser (the WordPress import parses its export file client-side).

// Covers the entities that actually show up in WordPress-authored content (curly quotes,
// dashes, ellipsis, nbsp, and the universal XML five) plus numeric/hex refs — not the
// full HTML5 named-entity table, which WP content essentially never uses beyond these.
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'',
  nbsp: ' ', hellip: '…', mdash: '—', ndash: '–',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  copy: '©', reg: '®', trade: '™', deg: '°',
  laquo: '«', raquo: '»',
}

export function decodeHtmlEntities(str: string): string {
  return str.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, ent: string) => {
    if (ent[0] === '#') {
      const isHex = ent[1] === 'x' || ent[1] === 'X'
      const code = Number.parseInt(isHex ? ent.slice(2) : ent.slice(1), isHex ? 16 : 10)
      if (Number.isNaN(code)) return whole
      try {
        return String.fromCodePoint(code)
      } catch {
        return whole
      }
    }
    return NAMED_ENTITIES[ent] ?? NAMED_ENTITIES[ent.toLowerCase()] ?? whole
  })
}

const HTML_ESCAPE_MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }

/** Escapes text for HTML element content and quoted attribute values. */
export function escapeHtml(str: string): string {
  return str.replace(/[&<>"']/g, c => HTML_ESCAPE_MAP[c]!)
}

/**
 * Removes `<script>` and `<style>` elements with their contents, so code isn't read as the
 * page's words. For text extraction only: it doesn't make HTML safe to render.
 */
export function dropScriptAndStyle(html: string): string {
  return html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\b[^>]*>/gi, '')
}

export function stripHtmlToPlainText(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
}
