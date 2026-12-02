import { defineEventHandler, setHeader } from 'h3'
import { getSiteInfo } from '../utils/site-info'
import { resolveStringSetting } from '../utils/settings'
import { withEdgeCache } from '../utils/edge-cache'

/**
 * Dynamic per-site Web App Manifest — required by iOS Safari 16.4+ so visitors can
 * "Add to Home Screen" and receive Web Push notifications.
 */
export default defineEventHandler(async (event) => {
  setHeader(event, 'Content-Type', 'application/manifest+json; charset=utf-8')
  setHeader(event, 'Cache-Control', 'public, max-age=3600')

  return withEdgeCache(event, 3600, async () => {
    const siteId = event.context.siteId
    const site = siteId ? await getSiteInfo(event, siteId) : null
    const [primaryColor, seoDesc, legacyDesc, appearanceIcon, legacyIcon] = siteId
      ? await Promise.all([
          resolveStringSetting(event, 'theme.primary_color'),
          resolveStringSetting(event, 'seo.description'),
          resolveStringSetting(event, 'seo.site_description'),
          resolveStringSetting(event, 'appearance.favicon_url'),
          resolveStringSetting(event, 'site.favicon'),
        ])
      : ['', '', '', '', '']

    const name = site?.name || 'NuxFlow'
    const siteDescription = seoDesc || legacyDesc
    const siteIcon = appearanceIcon || legacyIcon
    const themeColor = /^#[0-9a-f]{3,8}$/i.test(primaryColor) ? primaryColor : '#0f172a'

    const icons: Array<{ src: string; sizes: string; type?: string }> = []
    if (siteIcon) {
      icons.push({ src: siteIcon, sizes: '192x192' }, { src: siteIcon, sizes: '512x512' })
    }
    else {
      icons.push(
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
        { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' },
      )
    }

    return {
      name,
      short_name: name.slice(0, 24),
      ...(siteDescription ? { description: siteDescription } : {}),
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: '#ffffff',
      theme_color: themeColor,
      icons,
    }
  })
})
