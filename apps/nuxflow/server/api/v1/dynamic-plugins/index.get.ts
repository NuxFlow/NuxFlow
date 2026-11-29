import { defineEventHandler } from 'h3'
import { useDb } from '../../../utils/db'
import { requireRoleOrApiKey } from '../../../utils/permissions'
import { parseCapabilitiesText } from '../../../utils/plugin-package'
import { missingRequiredPluginSettings } from '../../../utils/plugin-settings'
import { sha256Hex } from '../../../utils/buffer'
import { permissionsCovered } from '../../../../shared/lib/plugin-permissions'
import { dynamicPlugins, pluginStorage } from '@nuxflow/db/schema'
import { count, eq, sql } from 'drizzle-orm'
import type { AdminDynamicPluginsResponse } from '../../../../shared/lib/plugin-types'

async function formatKeyFingerprint(publicKey: string): Promise<string | null> {
  const trimmed = publicKey.trim()
  if (!trimmed) return null
  const hex = (await sha256Hex(trimmed)).slice(0, 16)
  return hex.match(/.{1,4}/g)?.join(':') ?? hex
}

export default defineEventHandler(async (event): Promise<AdminDynamicPluginsResponse> => {
  await requireRoleOrApiKey(event, 'admin', 'manage:plugins')
  const db = useDb(event)
  const siteId = event.context.siteId
  if (!siteId) return { plugins: [] }

  const [rows, storageRows] = await Promise.all([
    db.query.dynamicPlugins.findMany({
      where: eq(dynamicPlugins.siteId, siteId),
    }),
    db.select({
      pluginId: pluginStorage.pluginId,
      keys: count(),
      bytes: sql<number>`coalesce(sum(${pluginStorage.size}), 0)`,
    })
      .from(pluginStorage)
      .where(eq(pluginStorage.siteId, siteId))
      .groupBy(pluginStorage.pluginId),
  ])
  const storageByPlugin = new Map(storageRows.map(r => [r.pluginId, { keys: Number(r.keys ?? 0), bytes: Number(r.bytes ?? 0) }]))

  const plugins = await Promise.all(rows.map(async ({ settingsValues, capabilities, ...row }) => {
    const parsed = (() => {
      try {
        return parseCapabilitiesText(capabilities)
      } catch {
        return { permissions: [], settings: [] }
      }
    })()
    const storage = storageByPlugin.get(row.id) ?? { keys: 0, bytes: 0 }
    return {
      ...row,
      updatedAt: row.updatedAt ?? null,
      keyFingerprint: await formatKeyFingerprint(row.publisherPublicKey),
      storageBytes: storage.bytes,
      storageKeys: storage.keys,
      permissions: parsed.permissions,
      grantedPermissions: row.grantedPermissions ?? [],
      hasSettings: parsed.settings.length > 0,
      missingRequiredSettings: missingRequiredPluginSettings(parsed.settings, settingsValues ?? null).map(f => f.label),
      // Asks for permissions that haven't been approved — enabling shows the review.
      needsApproval: !permissionsCovered(parsed.permissions, row.grantedPermissions),
    }
  }))

  return {
    // settingsValues is never sent (it holds encrypted secrets) — the settings form reads
    // a masked copy from GET /api/v1/dynamic-plugins/:id/settings instead.
    plugins,
  }
})
