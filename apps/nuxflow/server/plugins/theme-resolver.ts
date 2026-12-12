import { getRequestURL } from 'h3'
import { themeInsertIndex } from '../utils/theme-head-order'
import { defineNitroPlugin } from 'nitropack/runtime'
import { getCfBindings } from '../utils/cf-env'
import { loadSiteThemeCss } from '../utils/site-styles'
import { errorMessage } from '../utils/errors'

const PREVIEW_BAR = '<div data-nuxflow-preview-bar style="position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483647;display:flex;gap:12px;align-items:center;padding:8px 14px;border-radius:999px;background:#0f172a;color:#f8fafc;font:500 13px/1.4 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.25)">'
  + 'Previewing a theme. Visitors still see the active one.'
  + '<a href="/?__theme_exit=1" style="color:#5eead4;text-decoration:underline">Exit preview</a></div>'

export default defineNitroPlugin((nitro) => {
  nitro.hooks.hook('request', async (event) => {
    // Populate module-level KV cache on every standard incoming request
    getCfBindings(event)
  })

  // Inject active CSS theme as an inline <style> block into every SSR page response.
  // Inlining avoids an extra HTTP round-trip and means the correct styles are present
  // on first paint with no flash of the default theme.
  nitro.hooks.hook('render:html', async (html, { event }) => {
    const siteId = event.context.siteId
    if (!siteId) return

    // Theme CSS is for the public site only — never inject into the admin UI.
    // Admin pages get --nuxflow-primary from site-settings-resolver.ts instead.
    if (getRequestURL(event).pathname.startsWith('/admin')) return

    try {
      // server/middleware/06.theme-preview.ts sets themePreviewId only for an admin (or
      // higher) of THIS site who asked for a preview. A preview always reads the DB and
      // is never cached under the site's key, or every visitor would see it.
      const { baseCss, css, isPreview, isCustomizer } = await loadSiteThemeCss(event, siteId, event.context.themePreviewId)

      const blocks: string[] = []
      if (baseCss) blocks.push(`<style data-nuxflow-theme="base">${baseCss}</style>`)
      if (css) {
        const marker = isPreview ? '="preview"' : isCustomizer ? '="customizer"' : ''
        blocks.push(`<style data-nuxflow-theme${marker}>${css}</style>`)
      }
      // Theme CSS goes *before* the site's own accent colour and fonts (site-settings-
      // resolver.ts, whose hook runs first): a theme setting its own colours and fonts (a
      // starter's) used to win the cascade over what the admin chose (QA BUG-013).
      html.head.splice(themeInsertIndex(html.head), 0, ...blocks)
      // A bar on every previewed page, so the admin can tell (and leave) the preview.
      if (isPreview) html.bodyAppend.push(PREVIEW_BAR)
    }
    catch (err) {
      console.error('[nuxflow:theme-resolver] CSS injection failed:', errorMessage(err, String(err)))
    }
  })
})
