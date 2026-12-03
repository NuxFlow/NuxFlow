export interface PluginManifest {
  id: string
  name: string
  version: string
  description?: string
  publisherPublicKey?: string // ML-DSA-87 `mldsa87:…` — present after `nuxflow plugin keygen`
  permissions?: string[]
  settings?: Record<string, unknown>[]
}

export const PLUGIN_ID_RE = /^[a-z0-9][\w.-]{0,99}$/i

export const SIMPLE_PERMISSIONS = [
  'storage',
  'content:read',
  'content:write',
  'ai',
  'notify',
  'user:read',
] as const

export const PLUGIN_HOOK_EVENTS = [
  'content.published',
  'content.updated',
  'content.unpublished',
  'form.submitted',
  'comment.created',
  'comment.approved',
  'chat.lead',
  'order.paid',
  'booking.created',
  'member.registered',
  'mailing_list.subscribed',
  'media.uploaded',
] as const

export const PLUGIN_SETTING_TYPES = [
  'text',
  'textarea',
  'secret',
  'toggle',
  'number',
  'select',
  'url',
] as const

export const MAX_NETWORK_HOSTS = 20
export const MAX_SETTINGS_FIELDS = 30

const SIMPLE_PERMISSION_SET = new Set<string>(SIMPLE_PERMISSIONS)
const HOOK_EVENT_SET = new Set<string>(PLUGIN_HOOK_EVENTS)
const SETTING_TYPE_SET = new Set<string>(PLUGIN_SETTING_TYPES)
const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const SETTING_KEY_RE = /^[a-z][a-z0-9_]{0,63}$/
const RESERVED_TLDS = new Set([
  'localhost',
  'local',
  'internal',
  'localdomain',
  'home',
  'lan',
  'test',
  'invalid',
  'example',
])

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Validates basic identity fields on `nuxflow.plugin.json`. */
export function validatePluginManifest(manifest: PluginManifest): void {
  if (typeof manifest.id !== 'string' || !PLUGIN_ID_RE.test(manifest.id)) {
    throw new Error('Plugin "id" in nuxflow.plugin.json may only use letters, digits, dots, underscores and hyphens (max 100)')
  }
  if (typeof manifest.name !== 'string' || !manifest.name.trim() || manifest.name.length > 200) {
    throw new Error('Plugin "name" in nuxflow.plugin.json is required (max 200 characters)')
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim() || manifest.version.length > 50) {
    throw new Error('Plugin "version" in nuxflow.plugin.json is required (max 50 characters)')
  }
}

function validateNetworkHost(host: string): string | null {
  if (host.length > 253) return 'is too long'
  const bare = host.startsWith('*.') ? host.slice(2) : host
  const labels = bare.split('.')
  if (labels.length < 2 || labels.some(l => !HOST_LABEL_RE.test(l))) {
    return 'must be a domain name like api.example.com'
  }
  if (/^\d+$/.test(labels[labels.length - 1]!)) {
    return 'must be a domain name, not an IP address'
  }
  if (RESERVED_TLDS.has(labels[labels.length - 1]!)) {
    return 'must be a public domain'
  }
  return null
}

function validatePermission(permission: string): void {
  if (SIMPLE_PERMISSION_SET.has(permission)) return
  if (permission.startsWith('network:')) {
    const err = validateNetworkHost(permission.slice('network:'.length))
    if (err) throw new Error(`Invalid permission "${permission}": host ${err}`)
    return
  }
  if (permission.startsWith('hook:')) {
    const event = permission.slice('hook:'.length)
    if (!HOOK_EVENT_SET.has(event)) {
      throw new Error(`Invalid permission "${permission}": unknown event (known: ${PLUGIN_HOOK_EVENTS.join(', ')})`)
    }
    return
  }
  throw new Error(`Unknown permission "${permission}" in nuxflow.plugin.json`)
}

function validateSettingDefault(
  type: string,
  value: unknown,
  options?: { label: string, value: string }[],
): string | null {
  if (value === null || value === undefined || value === '') return null
  switch (type) {
    case 'toggle':
      return typeof value === 'boolean' ? null : 'must be true or false'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'must be a number'
    case 'select':
      return typeof value === 'string' && options?.some(o => o.value === value) ? null : 'must be one of the listed options'
    case 'url':
      if (typeof value !== 'string' || value.length > 2048) return 'must be a URL'
      try {
        const u = new URL(value)
        return u.protocol === 'https:' || u.protocol === 'http:' ? null : 'must be an http(s) URL'
      } catch {
        return 'must be a URL'
      }
    case 'textarea':
      return typeof value === 'string' && value.length <= 20_000 ? null : 'must be text (max 20,000 characters)'
    default:
      return typeof value === 'string' && value.length <= 2000 ? null : 'must be text (max 2,000 characters)'
  }
}

function validateSettingField(raw: unknown, index: number): string {
  const where = `settings[${index}]`
  if (!isPlainObject(raw)) throw new Error(`${where} must be an object`)
  const { key, label, type, description, required, options } = raw

  if (typeof key !== 'string' || !SETTING_KEY_RE.test(key)) {
    throw new Error(`${where}.key must be lower-case letters, digits and _ (starting with a letter)`)
  }
  if (typeof label !== 'string' || !label.trim() || label.length > 120) {
    throw new Error(`${where}.label is required (max 120 characters)`)
  }
  if (typeof type !== 'string' || !SETTING_TYPE_SET.has(type)) {
    throw new Error(`${where}.type must be one of ${PLUGIN_SETTING_TYPES.join(', ')}`)
  }
  if (description !== undefined && (typeof description !== 'string' || description.length > 500)) {
    throw new Error(`${where}.description must be a string (max 500 characters)`)
  }
  if (required !== undefined && typeof required !== 'boolean') {
    throw new Error(`${where}.required must be true or false`)
  }

  let parsedOptions: { label: string, value: string }[] | undefined
  if (type === 'select') {
    if (!Array.isArray(options) || options.length === 0 || options.length > 100) {
      throw new Error(`${where}.options must list 1–100 choices`)
    }
    parsedOptions = options.map((o, i) => {
      if (!isPlainObject(o) || typeof o.value !== 'string' || typeof o.label !== 'string') {
        throw new Error(`${where}.options[${i}] needs a string label and value`)
      }
      return { label: o.label, value: o.value }
    })
  }

  if (raw.default !== undefined) {
    if (type === 'secret') {
      throw new Error(`${where}: a secret field can't have a default`)
    }
    const err = validateSettingDefault(type, raw.default, parsedOptions)
    if (err) throw new Error(`${where}.default ${err}`)
  }

  return key
}

/**
 * Validates `permissions` and `settings` in `nuxflow.plugin.json` against the server's
 * rules and returns the canonical capabilities JSON string, or `undefined` when empty.
 */
export function validateCapabilities(manifest: PluginManifest): string | undefined {
  const { permissions, settings } = manifest
  if (permissions === undefined && settings === undefined) return undefined

  if (permissions !== undefined && (!Array.isArray(permissions) || permissions.some(p => typeof p !== 'string'))) {
    throw new Error('"permissions" in nuxflow.plugin.json must be an array of strings')
  }
  if (settings !== undefined && !Array.isArray(settings)) {
    throw new Error('"settings" in nuxflow.plugin.json must be an array')
  }
  if ((settings?.length ?? 0) > MAX_SETTINGS_FIELDS) {
    throw new Error(`A plugin can declare at most ${MAX_SETTINGS_FIELDS} settings in nuxflow.plugin.json`)
  }

  const networkCount = (permissions ?? []).filter(p => p.startsWith('network:')).length
  if (networkCount > MAX_NETWORK_HOSTS) {
    throw new Error(`A plugin can ask for at most ${MAX_NETWORK_HOSTS} network hosts`)
  }

  for (const p of permissions ?? []) {
    validatePermission(p)
  }

  const seenKeys = new Set<string>()
  for (let i = 0; i < (settings ?? []).length; i++) {
    const key = validateSettingField(settings![i], i)
    if (seenKeys.has(key)) {
      throw new Error(`settings: duplicate key "${key}"`)
    }
    seenKeys.add(key)
  }

  if ((permissions?.length ?? 0) === 0 && (settings?.length ?? 0) === 0) return undefined
  return JSON.stringify({ permissions: permissions ?? [], settings: settings ?? [] })
}

/** Validates `src/blocks.json` structure and enforces `{pluginId}/{blockName}` IDs. */
export function validateBlockDefinitions(pluginId: string | undefined, text: string): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    throw new Error(`src/blocks.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`, { cause: err })
  }
  if (!Array.isArray(parsed)) {
    throw new TypeError('src/blocks.json must contain a JSON array')
  }
  for (let i = 0; i < parsed.length; i++) {
    const block = parsed[i]
    if (!isPlainObject(block) || typeof block.id !== 'string' || !block.id.trim() || typeof block.name !== 'string' || !block.name.trim()) {
      throw new TypeError(`src/blocks.json[${i}] must be an object with non-empty string "id" and "name" fields`)
    }
    if (pluginId && !block.id.startsWith(`${pluginId}/`)) {
      throw new Error(`Block id "${block.id}" in src/blocks.json must start with "${pluginId}/"`)
    }
  }
}

/** Ensures `dist/plugin.json` matches the current `nuxflow.plugin.json` id and version. */
export function assertDistMatchesManifest(
  manifest: Pick<PluginManifest, 'id' | 'version'>,
  dist: Record<string, unknown>,
): void {
  if (dist.id !== manifest.id || dist.version !== manifest.version) {
    throw new Error(
      `dist/plugin.json (${String(dist.id ?? 'unknown')}@${String(dist.version ?? 'unknown')}) is out of date with nuxflow.plugin.json (${manifest.id}@${manifest.version}) — run \`nuxflow plugin build\` first`,
    )
  }
}
