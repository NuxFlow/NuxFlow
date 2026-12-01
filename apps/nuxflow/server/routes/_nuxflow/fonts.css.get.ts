import { defineEventHandler, getQuery, setHeader } from 'h3'
import { siteFont, siteFontsHref } from '../../../shared/lib/theme-customizer'
import { badRequest, httpError } from '../../utils/response'

const GSTATIC_FONT_URL_RE = /https:\/\/fonts\.gstatic\.com(\/s\/[\w./-]+\.(?:woff2|woff|ttf))/g

/**
 * Privacy-preserving Google Fonts CSS proxy: fetches the stylesheet server-side from
 * fonts.googleapis.com and rewrites font file URLs to `/_nuxflow/font-file?p=...` so
 * visitors' browsers never connect to Google or leak their IP address.
 */
export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const raw = typeof query.f === 'string' ? query.f : ''
  const requested = raw.split(',').map(s => s.trim()).filter(Boolean).slice(0, 8)
  const validNames = requested.map(n => siteFont(n)?.value).filter((n): n is string => Boolean(n))
  if (!validNames.length) {
    throw badRequest('Specify at least one valid font name.')
  }

  const upstreamUrl = siteFontsHref(validNames)
  if (!upstreamUrl) {
    throw badRequest('No valid fonts requested.')
  }

  const res = await fetch(upstreamUrl, {
    headers: {
      // Request woff2 format from Google Fonts
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    },
  })
  if (!res.ok) {
    throw httpError({ status: 502, message: 'Could not load font stylesheet.' })
  }

  const css = await res.text()
  const rewritten = css.replace(GSTATIC_FONT_URL_RE, (_match, path: string) => {
    return `/_nuxflow/font-file?p=${encodeURIComponent(path)}`
  })

  setHeader(event, 'Content-Type', 'text/css; charset=utf-8')
  setHeader(event, 'Cache-Control', 'public, max-age=604800, immutable')
  setHeader(event, 'X-Content-Type-Options', 'nosniff')
  return rewritten
})
