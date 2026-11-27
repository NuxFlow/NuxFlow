import { defineEventHandler, getHeaders, getRequestURL, getRouterParam, setHeader } from 'h3'
import { getCfBindings, getCloudflareContext, waitUntil } from '../../../utils/cf-env'
import { getEdgeCache } from '../../../utils/edge-cache'

// Serves MEDIA_BUCKET objects through this Worker — the zero-config R2 path (see the
// binding-only branch in getActiveProvider). Used when a site has the R2 binding but no
// public bucket URL configured; with a public URL, media is served straight from R2 and
// this route is never linked to.

// Content-addressed / ULID-immutable keys never rewritten in place, so they can be cached
// forever:
// - <siteId>/<ULID>.<ext> (direct upload)
// - <siteId>/<ULID>-<width>w.<ext> (responsive srcset variant)
// - <siteId>/wp-<24hex>.<ext> (WordPress import)
// - <siteId>/starters/<ULID>/... (starter install)
// - <siteId>/themes/<ULID>/... (theme install)
// Overwritable paths (e.g. non-ULID theme assets) get a short 5-minute cache instead.
const IMMUTABLE_UPLOAD_KEY = /^[^/]+\/(?:[0-9A-HJKMNP-TV-Z]{26}(?:-\d+w)?\.[a-z0-9]{1,10}|wp-[0-9a-f]{24}\.[a-z0-9]{1,10}|(?:starters|themes)\/[0-9A-HJKMNP-TV-Z]{26}\/.+)$/i

function decodeKey(raw: string): string | null {
  try {
    return raw.split('/').map(decodeURIComponent).join('/')
  } catch {
    return null
  }
}

export default defineEventHandler(async (event) => {
  if (event.method !== 'GET' && event.method !== 'HEAD') {
    setHeader(event, 'Allow', 'GET, HEAD')
    throw httpError({ status: 405, message: 'Method not allowed' })
  }

  const siteId = event.context.siteId
  const key = decodeKey(getRouterParam(event, 'key') ?? '')
  // Tenant isolation: a site's domain only ever serves that site's own objects, and no
  // path-traversal-shaped key is ever handed to the bucket.
  if (!siteId || !key || !key.startsWith(`${siteId}/`) || key.split('/').some(seg => seg === '' || seg === '.' || seg === '..')) {
    throw notFound()
  }

  const { r2 } = getCfBindings(event)
  if (!r2) throw notFound()

  const requestHeaders = new Headers()
  for (const [name, value] of Object.entries(getHeaders(event))) {
    if (value !== undefined) requestHeaders.set(name, value)
  }

  const isRangeRequest = requestHeaders.has('range')
  const cf = getCloudflareContext(event)
  const cacheReq = (cf?.request && !isRangeRequest)
    ? new Request(getRequestURL(event).toString(), { method: 'GET' })
    : null

  if (cacheReq && event.method === 'GET') {
    try {
      const cached = await getEdgeCache().match(cacheReq)
      if (cached) {
        const etag = cached.headers.get('etag')
        const ifNoneMatch = requestHeaders.get('if-none-match')
        if (etag && ifNoneMatch === etag) {
          return new Response(null, { status: 304, headers: cached.headers })
        }
        return cached
      }
    } catch {
      // Cache read failure falls through to R2.
    }
  }

  if (event.method === 'HEAD') {
    const headObj = typeof r2.head === 'function'
      ? await r2.head(key)
      : await r2.get(key, { onlyIf: requestHeaders })
    if (!headObj) throw notFound()
    const maybeBody = (headObj as { body?: ReadableStream | null }).body
    if (maybeBody) {
      void maybeBody.cancel().catch(() => {})
    }

    const headers = new Headers()
    headObj.writeHttpMetadata(headers)
    headers.set('ETag', headObj.httpEtag)
    headers.set('Accept-Ranges', 'bytes')
    headers.set('Cache-Control', IMMUTABLE_UPLOAD_KEY.test(key)
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=300')
    headers.set('Content-Security-Policy', 'sandbox; default-src \'none\'; style-src \'unsafe-inline\'')
    headers.set('X-Content-Type-Options', 'nosniff')
    headers.set('Content-Length', String(headObj.size))

    const ifNoneMatch = requestHeaders.get('if-none-match')
    if (ifNoneMatch && ifNoneMatch === headObj.httpEtag) {
      return new Response(null, { status: 304, headers })
    }
    return new Response(null, { status: 200, headers })
  }

  // onlyIf honours If-None-Match/If-Modified-Since (a failed precondition returns the
  // object without a body → 304); range honours Range for audio/video seeking.
  const object = await r2.get(key, { onlyIf: requestHeaders, range: requestHeaders })
  if (!object) throw notFound()

  const headers = new Headers()
  object.writeHttpMetadata(headers)
  headers.set('ETag', object.httpEtag)
  headers.set('Accept-Ranges', 'bytes')
  headers.set('Cache-Control', IMMUTABLE_UPLOAD_KEY.test(key)
    ? 'public, max-age=31536000, immutable'
    : 'public, max-age=300')
  // Served from the site's own origin, so the response must never be able to act as a
  // page on it: an opaque-origin sandbox + no MIME sniffing makes even a sanitizer-missed
  // SVG inert when opened directly (SVGs also carry Content-Disposition: attachment from
  // their upload metadata). <img>/<video>/CSS embedding ignores both headers.
  headers.set('Content-Security-Policy', 'sandbox; default-src \'none\'; style-src \'unsafe-inline\'')
  headers.set('X-Content-Type-Options', 'nosniff')

  if (!('body' in object)) {
    return new Response(null, { status: 304, headers })
  }

  let status = 200
  const range = object.range as { offset?: number; length?: number; suffix?: number } | undefined
  if (range && isRangeRequest) {
    const offset = range.suffix !== undefined ? object.size - range.suffix : (range.offset ?? 0)
    const length = range.length ?? object.size - offset
    headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${object.size}`)
    headers.set('Content-Length', String(length))
    status = 206
  } else {
    headers.set('Content-Length', String(object.size))
  }

  if (cacheReq && status === 200 && object.body) {
    const [toVisitor, toCache] = object.body.tee()
    waitUntil(event, getEdgeCache().put(cacheReq, new Response(toCache, { status: 200, headers })).catch(() => {}))
    return new Response(toVisitor, { status, headers })
  }

  return new Response(object.body, { status, headers })
})
