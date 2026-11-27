import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../../utils/db'
import { requireRoleOrApiKey } from '../../../../utils/permissions'
import { writeAuditLog } from '../../../../utils/audit'
import { waitUntil } from '../../../../utils/cf-env'
import { putThemeCSS } from '../../../../utils/cf-theme-kv'
import { getThemeByIdOrThrow } from '../../../../utils/resource-queries'
import { themes } from '@nuxflow/db/schema'
import { scopedById } from '../../../../utils/db-helpers'
import { purgeAllPublicPages } from '../../../../utils/edge-cache'
import { requireSiteId } from '../../../../utils/site-context'

const bodySchema = z.object({
  css: z.string().trim().min(1, 'css is required'),
  name: z.string().trim().min(1).max(100).optional(),
  version: z.string().max(50).optional(),
})

export default defineEventHandler(async (event) => {
  const { userId } = await requireRoleOrApiKey(event, 'admin', 'manage:themes')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const { css, name, version } = await parseBody(event, bodySchema)

  const theme = await getThemeByIdOrThrow(db, siteId, id, 'Theme not found', { id: true, hasCss: true })
  if (!theme.hasCss) throw badRequest('Only CSS themes can be updated this way')

  await putThemeCSS(event, siteId, id, css.trim())

  const metaUpdate: Partial<typeof themes.$inferInsert> = {}
  if (name?.trim()) metaUpdate.name = name.trim()
  if (version?.trim()) metaUpdate.version = version.trim()
  if (Object.keys(metaUpdate).length > 0) {
    await db.update(themes)
      .set(metaUpdate)
      .where(scopedById(themes.id, id, themes.siteId, siteId))
  }

  await writeAuditLog(event, userId, { action: 'update_css', resource: 'theme', resourceId: id })

  // Theme CSS is baked directly into every cached page's <style> block. Doesn't check
  // whether this specific theme is the active one — editing an inactive theme's CSS is
  // rare, and the cost of an unnecessary purge is far lower than the cost of a wrong
  // "this theme isn't active, so it's safe" assumption if it turns out to be the active
  // base theme, which isn't tracked via `isActive` at all (see theme.base_theme_id).
  waitUntil(event, purgeAllPublicPages(event, siteId).catch((err) => {
    console.error('[themes] Failed to purge page cache after CSS update:', err)
  }))

  return { success: true }
})
