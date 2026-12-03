import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { getDynamicPluginByIdOrThrow } from '../../../../utils/resource-queries'
import { parseCapabilitiesText } from '../../../../utils/plugin-package'
import { maskPluginSettings } from '../../../../utils/plugin-settings'
import { requireSiteId } from '../../../../utils/site-context'
import { pluginStorage } from '@nuxflow/db/schema'
import { and, desc, eq } from 'drizzle-orm'
import { parseQuery } from '../../../../utils/validate'

const querySchema = z.object({
  include: z.enum(['storage']).optional().catch(undefined),
})

// The plugin's settings form: its declared fields plus the current values, with secret
// values replaced by the mask (never decrypted for the browser). When `?include=storage`
// is set, also returns the plugin's stored KV key metadata for the Plugins details panel
// (reuses this route to avoid adding a new typed route under /api — Nitro TS2589 ceiling).
export default defineEventHandler(async (event) => {
  await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const plugin = await getDynamicPluginByIdOrThrow(db, siteId, id)
  const { settings } = parseCapabilitiesText(plugin.capabilities)
  const query = parseQuery(event, querySchema)
  if (query.include === 'storage') {
    const storage = await db.select({
      key: pluginStorage.key,
      size: pluginStorage.size,
      updatedAt: pluginStorage.updatedAt,
      expiresAt: pluginStorage.expiresAt,
    })
      .from(pluginStorage)
      .where(and(eq(pluginStorage.siteId, siteId), eq(pluginStorage.pluginId, id)))
      .orderBy(desc(pluginStorage.updatedAt))
      .limit(100)
    return { fields: settings, values: maskPluginSettings(settings, plugin.settingsValues ?? null), storage }
  }
  return { fields: settings, values: maskPluginSettings(settings, plugin.settingsValues ?? null) }
})
