import { defineEventHandler, getRequestURL, getRouterParam, sendRedirect, setHeader } from 'h3'
import { z } from 'zod'
import { getCloudflareContext, waitUntil } from '../../../utils/cf-env'
import { currentCacheVersion, versionedCacheUrl } from '../../../utils/cache-version'
import { useReplicaDb } from '../../../utils/db'
import { getEdgeCache } from '../../../utils/edge-cache'
import { absoluteUrl } from '../../../utils/media-url'
import { notFound, httpError } from '../../../utils/response'
import { getSeoSettings } from '../../../utils/seo'
import { loadShareImageFonts, loadShareImageLogo, loadShareImageLook } from '../../../utils/share-image'
import { renderShareImagePng } from '../../../utils/share-image-render'
import { requireSiteId } from '../../../utils/site-context'
import { parseQuery } from '../../../utils/validate'
import { shareImageLayout } from '../../../../shared/lib/share-image'

// /_nuxflow/og/<item id>.png?v=<version>: a page's automatic share image (SEO audit C3,
// server/utils/share-image.ts). Drawn once per Cloudflare location and kept in its edge
// cache under the site's cache version, so a change of colour or font draws it afresh.
// The address changes with the title, so browsers and social networks may keep it forever.
const FILE_RE = /^([0-9A-Z]{26})\.png$/i
const querySchema = z.object({ v: z.string().regex(/^[0-9a-z]{1,13}$/) })
const IMMUTABLE = 'public, max-age=31536000, immutable'

export default defineEventHandler(async (event) => {
  const siteId = requireSiteId(event)
  const itemId = FILE_RE.exec(getRouterParam(event, 'file') ?? '')?.[1]
  if (!itemId) throw notFound()
  const { v } = parseQuery(event, querySchema)

  const cache = getCloudflareContext(event)?.request ? getEdgeCache() : null
  // Keyed on the path and `v` only: with the full request URL, any extra query string
  // (`?v=…&x=1`, `&x=2`, …) missed the cache and drew the picture again, so anyone could
  // spend the Worker's CPU and the Google Fonts fetches as often as they liked.
  const url = getRequestURL(event)
  const keyUrl = `${url.origin}${url.pathname}?v=${v}`
  const key = cache ? new Request(versionedCacheUrl(keyUrl, await currentCacheVersion(event)), { method: 'GET' }) : null
  if (cache && key) {
    const hit = await cache.match(key).catch(() => undefined)
    if (hit) return hit
  }

  const db = useReplicaDb(event)
  const source = await loadShareImageLook(db, siteId, itemId, v)
  if (!source) throw notFound('No share image here')
  const { logoUrl, ...look } = source
  const logo = logoUrl ? await loadShareImageLogo(event, siteId, logoUrl, getRequestURL(event).origin) : null

  let png: Uint8Array
  try {
    const fonts = await loadShareImageFonts(look)
    try {
      png = await renderShareImagePng(shareImageLayout({ ...look, logo }), fonts)
    } catch (err) {
      // A logo satori can't draw (an unusual SVG, say) mustn't cost the page its picture.
      if (!logo) throw err
      console.warn('[share-image] drawing without the logo', itemId, err)
      png = await renderShareImagePng(shareImageLayout(look), fonts)
    }
  } catch (err) {
    console.error('[share-image] could not draw', itemId, err)
    // The site's default share image is better than none; don't let anything keep this answer.
    const fallback = (await getSeoSettings(db, siteId)).ogImage
    setHeader(event, 'Cache-Control', 'no-store')
    if (fallback) return sendRedirect(event, absoluteUrl(fallback, getRequestURL(event).origin), 302)
    throw httpError({ status: 503, message: 'The share image could not be drawn just now.' })
  }

  const response = new Response(png as Uint8Array<ArrayBuffer>, { headers: { 'Content-Type': 'image/png', 'Cache-Control': IMMUTABLE, 'X-Content-Type-Options': 'nosniff' } })
  if (cache && key) waitUntil(event, cache.put(key, response.clone()).catch(err => console.error('[share-image] cache write failed', err)))
  return response
})
