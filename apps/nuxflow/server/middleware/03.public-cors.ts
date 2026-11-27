import { defineEventHandler, getRequestURL, setResponseHeaders, setResponseStatus } from 'h3'
/**
 * Public read-only API CORS headers for `/api/public/**`.
 *
 * Allows headless frontends, static sites, and third-party embeds to fetch anonymous
 * public content (`GET /api/public/pages`, `/posts`, `/events`, `/site`, `/menus`, etc.)
 * across origins. Deliberately never sets `Access-Control-Allow-Credentials` and only
 * allows read-only methods on preflight.
 */
export default defineEventHandler((event) => {
  const pathname = getRequestURL(event).pathname
  if (!pathname.startsWith('/api/public/')) return

  setResponseHeaders(event, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'Access-Control-Max-Age': '86400',
  })

  if (event.method === 'OPTIONS') {
    setResponseStatus(event, 204)
    return ''
  }
})
