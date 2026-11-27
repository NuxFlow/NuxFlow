// Values for a plugin's declared settings form (manifest `settings`). Stored on the
// plugin's own row; secret fields are AES-GCM encrypted with the same key derivation as
// sensitive site settings (encryption.ts) and only ever decrypted for the plugin itself
// (plugin-api.ts getSettings) — the admin API returns whether a secret is set, never its value.
import { useRuntimeConfig } from 'nitropack/runtime'
import { decryptText, encryptText } from './encryption'
import type { H3Event } from 'h3'
import { SECRET_MASK, resolveStringSetting, saveSetting } from './settings'
import { validateSettingValue, type PluginSettingField } from '../../shared/lib/plugin-permissions'

export type StoredPluginSettings = Record<string, unknown>

function encryptionSecret(): string {
  return useRuntimeConfig().betterAuthSecret as string
}

/** Settings as the plugin sees them: defaults filled in, secrets decrypted. */
export async function resolvePluginSettings(fields: PluginSettingField[], stored: StoredPluginSettings | null): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {}
  for (const field of fields) {
    const value = stored?.[field.key]
    if (value === undefined || value === null || value === '') {
      out[field.key] = field.default ?? null
      continue
    }
    if (field.type === 'secret') {
      try {
        out[field.key] = await decryptText(String(value), encryptionSecret())
      } catch {
        // Encrypted under a different secret (e.g. restored from another deployment) —
        // unusable, so it reads as unset rather than handing the plugin ciphertext.
        out[field.key] = null
      }
      continue
    }
    out[field.key] = value
  }
  return out
}

/** Settings as the admin form sees them: secrets replaced by the mask when set. */
export function maskPluginSettings(fields: PluginSettingField[], stored: StoredPluginSettings | null): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const field of fields) {
    const value = stored?.[field.key]
    if (field.type === 'secret') out[field.key] = value ? SECRET_MASK : ''
    else out[field.key] = value ?? field.default ?? (field.type === 'toggle' ? false : '')
  }
  return out
}

/**
 * Validates submitted values against the declared fields and returns the new stored
 * object. Unknown keys are rejected. A secret submitted as the mask keeps its stored
 * value; an empty secret clears it.
 */
export async function buildStoredPluginSettings(
  fields: PluginSettingField[],
  stored: StoredPluginSettings | null,
  incoming: Record<string, unknown>,
): Promise<StoredPluginSettings> {
  const known = new Set(fields.map(f => f.key))
  for (const key of Object.keys(incoming)) {
    if (!known.has(key)) throw validationError(`Unknown setting: ${key}`)
  }
  const next: StoredPluginSettings = {}
  for (const field of fields) {
    const provided = Object.prototype.hasOwnProperty.call(incoming, field.key)
    if (field.type === 'secret') {
      const submitted = incoming[field.key]
      // Not sent, or sent back as the mask the form was given: keep what's stored.
      if (!provided || submitted === SECRET_MASK) {
        if (stored?.[field.key]) next[field.key] = stored[field.key]
        else if (field.required) throw validationError(`${field.label} is required`)
        continue
      }
      if (submitted !== null && typeof submitted !== 'string') throw validationError(`${field.label} must be text`)
      const err = validateSettingValue(field, submitted)
      if (err) throw validationError(`${field.label} ${err}`)
      if (submitted) next[field.key] = await encryptText(submitted, encryptionSecret())
      continue
    }
    const submitted = provided ? incoming[field.key] : stored?.[field.key]
    const value = submitted === '' ? null : submitted
    const err = validateSettingValue(field, value)
    if (err) throw validationError(`${field.label} ${err}`)
    if (value !== null && value !== undefined) next[field.key] = value
  }
  return next
}

/** Required settings fields that currently have no configured value (or default). */
export function missingRequiredPluginSettings(fields: PluginSettingField[], stored: StoredPluginSettings | null): PluginSettingField[] {
  return fields.filter((field) => {
    if (!field.required) return false
    const value = stored?.[field.key]
    if (value !== undefined && value !== null && value !== '') return false
    if (field.type !== 'secret' && field.default !== undefined && field.default !== null && field.default !== '') return false
    return true
  })
}

/** Keeps only stored values whose field still exists with the same type (after an update). */
export function carryOverPluginSettings(fields: PluginSettingField[], previousFields: PluginSettingField[], stored: StoredPluginSettings | null): StoredPluginSettings | null {
  if (!stored) return null
  const previousTypes = new Map(previousFields.map(f => [f.key, f.type]))
  const out: StoredPluginSettings = {}
  for (const field of fields) {
    if (stored[field.key] === undefined || previousTypes.get(field.key) !== field.type) continue
    if (field.type !== 'secret' && validateSettingValue({ ...field, required: false }, stored[field.key])) continue
    out[field.key] = stored[field.key]
  }
  return Object.keys(out).length > 0 ? out : null
}

const LAYOUT_REGION_KEYS = ['layout.header_block', 'layout.footer_block'] as const

/**
 * Lets go of the header/footer regions a plugin's block fills, when the plugin is switched
 * off or removed. The layout falls back to the built-in header and footer either way, but a
 * setting left pointing at a gone block would come back to life on a reinstall the admin
 * didn't mean as a layout choice, and Themes → Layout regions would show a block that isn't there.
 * Returns whether anything changed (the caller purges `/api/public/site`).
 */
export async function releasePluginLayoutRegions(event: H3Event, pluginId: string): Promise<boolean> {
  let changed = false
  for (const key of LAYOUT_REGION_KEYS) {
    const value = await resolveStringSetting(event, key)
    if (value.startsWith(`${pluginId}/`)) {
      await saveSetting(event, key, '')
      changed = true
    }
  }
  return changed
}
