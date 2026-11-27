import { defineEventHandler, getRouterParam } from 'h3'
import { useDb } from '../../../../utils/db'
import { requireRoleOrApiKey } from '../../../../utils/permissions'
import { getThemeCSS } from '../../../../utils/cf-theme-kv'
import { getThemeByIdOrThrow } from '../../../../utils/resource-queries'
import { requireSiteId } from '../../../../utils/site-context'

/** A CSS theme's stylesheet, for Themes → Edit CSS (which replaces it whole on save). */
export default defineEventHandler(async (event) => {
  await requireRoleOrApiKey(event, 'admin', 'manage:themes')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const theme = await getThemeByIdOrThrow(db, siteId, id, 'Theme not found', { id: true, hasCss: true, cssVersion: true })
  if (!theme.hasCss) return { css: '' }
  return { css: (await getThemeCSS(event, siteId, id, theme.cssVersion)) ?? '' }
})
