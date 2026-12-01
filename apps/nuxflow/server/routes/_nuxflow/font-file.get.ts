import { defineEventHandler, getQuery } from 'h3'
import { badRequest, httpError } from '../../utils/response'

const FONT_PATH_RE = /^\/s\/[\w./-]+\.(?:woff2|woff|ttf)$/

const MIME_BY_EXT: Record<string, string> = {
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
}

/**
 * Serves a font file from `https://fonts.gstatic.com/s/...` through the Worker so
 * visitors' browsers never contact Google servers directly.
 */
export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const p = typeof query.p === 'string' ? query.p : ''
  if (!FONT_PATH_RE.test(p) || p.includes('..')) {
    throw badRequest('Invalid font path.')
  }

  const res = await fetch(`https://fonts.gstatic.com${p}`)
  if (!res.ok || !res.body) {
    throw httpError({ status: res.status === 404 ? 404 : 502, message: 'Font file unavailable.' })
  }

  const ext = p.split('.').pop()?.toLowerCase() ?? 'woff2'
  const headers = new Headers({
    'Content-Type': MIME_BY_EXT[ext] ?? 'font/woff2',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  })
  return new Response(res.body, { status: 200, headers })
})
