/**
 * Resolves an anchor `href` inside rendered Canvas blocks to a Nuxt client-side route
 * target (`pathname + search + hash`), or `null` when the browser should handle the link
 * natively (external origin, hash-only jump, non-http scheme, or server-rendered / file
 * endpoints such as `/api/`, `/_nuxflow/`, feeds, or downloads).
 */
const SERVER_ONLY_PREFIXES = ['/api/', '/_nuxflow/', '/cdn-cgi/']
const SERVER_ONLY_PATHS = new Set(['/rss', '/rss.xml', '/atom', '/atom.xml', '/feed', '/feed.xml', '/sitemap.xml', '/robots.txt', '/llms.txt'])
const FILE_EXTENSIONS = /\.(?:xml|json|pdf|ics|txt|zip|mp3|mp4|wav|ogg|webm|png|jpe?g|webp|avif|gif|svg)$/i

export function resolveInternalLink(href: string | null | undefined, origin: string): string | null {
  if (!href) return null
  const trimmed = href.trim()
  if (!trimmed || trimmed.startsWith('#')) return null
  if (/^(?:mailto:|tel:|javascript:|data:|blob:)/i.test(trimmed)) return null

  let url: URL
  try {
    url = new URL(trimmed, origin)
  }
  catch {
    return null
  }

  if (url.origin !== origin) return null
  const path = url.pathname
  if (SERVER_ONLY_PREFIXES.some(prefix => path.startsWith(prefix))) return null
  if (SERVER_ONLY_PATHS.has(path)) return null
  if (FILE_EXTENSIONS.test(path)) return null

  return `${url.pathname}${url.search}${url.hash}`
}
