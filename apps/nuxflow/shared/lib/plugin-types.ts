// What Admin → Plugins gets from GET /api/v1/dynamic-plugins
// (server/api/v1/dynamic-plugins/index.get.ts). Never the plugin's settings values (they hold
// encrypted secrets): the settings form reads a masked copy from its own route. Import-free.

/** An installed dynamic plugin (only the fields the admin relies on; the row has more). */
export interface AdminDynamicPlugin {
  id: string
  name: string
  version: string
  description: string
  isActive: boolean
  hasServer: boolean
  hasClient: boolean
  installedAt: string
  updatedAt: string | null
  /** Short SHA-256 fingerprint of the pinned ML-DSA-87 publisher key, or null when unsigned. */
  keyFingerprint: string | null
  /** Total bytes and key count stored in plugin_storage for this plugin on this site. */
  storageBytes: number
  storageKeys: number
  /** What the plugin asks for (shared/lib/plugin-permissions.ts). */
  permissions: string[]
  /** What an admin approved when switching it on. */
  grantedPermissions: string[]
  /** The plugin has a settings form. */
  hasSettings: boolean
  /** Labels of required settings that still need a value before enabling. */
  missingRequiredSettings: string[]
  /** Asks for permissions that haven't been approved: enabling shows the review. */
  needsApproval: boolean
}

export interface PluginStorageItem {
  key: string
  size: number
  updatedAt: string
  expiresAt: string | null
}

export interface AdminDynamicPluginsResponse {
  plugins: AdminDynamicPlugin[]
}

/**
 * A plugin's Canvas block ids must start with "<plugin id>/", so one plugin can't
 * register a block under a built-in id or another plugin's. Checked on install, update
 * and restore (a backup's block list is editable and not covered by the checksum) and
 * again in the browser before registering.
 */
export function isOwnPluginBlockId(pluginId: string, blockId: unknown): boolean {
  return typeof blockId === 'string' && blockId.length > pluginId.length + 1 && blockId.startsWith(`${pluginId}/`)
}
