import { defineEventHandler, getRequestURL, setHeader } from 'h3'
import { withEdgeCacheKey } from '../../utils/edge-cache'
import { fetchGoogleReviews } from '../../utils/google-reviews'

// The Google Reviews block's data (server/utils/google-reviews.ts). Each Google call is billed
// to the site's own API key, so the answer is kept at the edge for an hour. Not under /api:
// another typed API route address trips TS2589.
const CACHE_SECONDS = 3600

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', `public, max-age=${CACHE_SECONDS}, stale-while-revalidate=${CACHE_SECONDS}`)
  // One cache key per site, whatever query string the request carries: keyed by the full
  // URL, `?x=1`, `?x=2`… each missed the cache and spent a billed Google call.
  const url = getRequestURL(event)
  return withEdgeCacheKey(event, `${url.origin}${url.pathname}`, CACHE_SECONDS, async () => ({ reviews: await fetchGoogleReviews(event) }))
})
