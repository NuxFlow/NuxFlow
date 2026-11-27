import { defineEventHandler, getRequestURL, sendRedirect, setHeader, setResponseStatus } from 'h3'
import { useDb } from '../utils/db'
import { findRedirect, recordRedirectHit, redirectTarget } from '../utils/redirect-cache'
import { waitUntil } from '../utils/cf-env'

export default defineEventHandler(async (event) => {
  const siteId = event.context.siteId
  if (!siteId) return

  // Only check non-API, non-admin paths. Matching uses the pathname only — the full path
  // includes the query string, so `/old-page?utm_source=x` used to miss a `/old-page` rule.
  const url = getRequestURL(event)
  const path = url.pathname
  if (path.startsWith('/api') || path.startsWith('/admin') || path.startsWith('/_')) return

  const db = useDb(event)
  const redirect = await findRedirect(db, siteId, path, url.search)
  if (!redirect) return

  waitUntil(event, recordRedirectHit(db, siteId, redirect.id).catch(() => {}))

  if (redirect.statusCode === 410) {
    // Gone: tells crawlers to drop the URL immediately rather than retrying a 404.
    setResponseStatus(event, 410)
    setHeader(event, 'Content-Type', 'text/html; charset=utf-8')
    setHeader(event, 'X-Robots-Tag', 'noindex')
    return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Gone</title></head><body><h1>This page has been removed</h1><p><a href="/">Go to the homepage</a></p></body></html>'
  }

  // Drop WordPress plain-permalink params (?p= / ?page_id=) when matched via a query rule.
  const forwardSearch = redirect.matchedQuery ? '' : url.search
  return sendRedirect(event, redirectTarget(redirect.to, forwardSearch), redirect.statusCode)
})
