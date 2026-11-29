import { describe, it, expect } from 'vitest'
import {
  assertDistMatchesManifest,
  MAX_NETWORK_HOSTS,
  MAX_SETTINGS_FIELDS,
  PLUGIN_HOOK_EVENTS,
  validateBlockDefinitions,
  validateCapabilities,
  validatePluginManifest,
} from '../src/utils/validate'

describe('CLI manifest & capabilities validation', () => {
  it('validates plugin manifest identity fields', () => {
    expect(() => validatePluginManifest({ id: 'my-plugin', name: 'My Plugin', version: '1.0.0' })).not.toThrow()
    expect(() => validatePluginManifest({ id: 'bad/id', name: 'My Plugin', version: '1.0.0' })).toThrow(/Plugin "id"/)
    expect(() => validatePluginManifest({ id: 'my-plugin', name: '   ', version: '1.0.0' })).toThrow(/Plugin "name"/)
    expect(() => validatePluginManifest({ id: 'my-plugin', name: 'My Plugin', version: '' })).toThrow(/Plugin "version"/)
  })

  it('accepts all 12 server hook events and rejects unknown ones', () => {
    expect(PLUGIN_HOOK_EVENTS).toHaveLength(12)
    for (const event of PLUGIN_HOOK_EVENTS) {
      const cap = validateCapabilities({
        id: 'p',
        name: 'P',
        version: '1.0.0',
        permissions: [`hook:${event}`],
      })
      expect(cap).toBe(JSON.stringify({ permissions: [`hook:${event}`], settings: [] }))
    }
    expect(() => validateCapabilities({
      id: 'p',
      name: 'P',
      version: '1.0.0',
      permissions: ['hook:not.a.hook'],
    })).toThrow(/unknown event/)
  })

  it('validates network:<host> rules and host count cap', () => {
    expect(validateCapabilities({
      id: 'p',
      name: 'P',
      version: '1.0.0',
      permissions: ['network:api.stripe.com', 'network:*.example.org'],
    })).toBeDefined()

    for (const bad of ['network:localhost', 'network:127.0.0.1', 'network:internal.local', 'network:singlelabel']) {
      expect(() => validateCapabilities({
        id: 'p',
        name: 'P',
        version: '1.0.0',
        permissions: [bad],
      })).toThrow(/Invalid permission/)
    }

    const tooMany = Array.from({ length: MAX_NETWORK_HOSTS + 1 }, (_, i) => `network:api${i}.example.org`)
    expect(() => validateCapabilities({
      id: 'p',
      name: 'P',
      version: '1.0.0',
      permissions: tooMany,
    })).toThrow(/at most 20 network hosts/)
  })

  it('validates settings schema including secret defaults, select options, and duplicates', () => {
    expect(validateCapabilities({
      id: 'p',
      name: 'P',
      version: '1.0.0',
      settings: [
        { key: 'mode', label: 'Mode', type: 'select', options: [{ label: 'Fast', value: 'fast' }], default: 'fast' },
        { key: 'api_key', label: 'API Key', type: 'secret', required: true },
      ],
    })).toBeDefined()

    expect(() => validateCapabilities({
      id: 'p',
      name: 'P',
      version: '1.0.0',
      settings: [{ key: 'api_key', label: 'API Key', type: 'secret', default: 'leak' }],
    })).toThrow(/secret field can't have a default/)

    expect(() => validateCapabilities({
      id: 'p',
      name: 'P',
      version: '1.0.0',
      settings: [
        { key: 'dup', label: 'One', type: 'text' },
        { key: 'dup', label: 'Two', type: 'text' },
      ],
    })).toThrow(/duplicate key/)

    const tooManySettings = Array.from({ length: MAX_SETTINGS_FIELDS + 1 }, (_, i) => ({
      key: `field_${i}`,
      label: `Field ${i}`,
      type: 'text',
    }))
    expect(() => validateCapabilities({
      id: 'p',
      name: 'P',
      version: '1.0.0',
      settings: tooManySettings,
    })).toThrow(/at most 30 settings/)
  })

  it('validates block definitions array and {pluginId}/ prefix', () => {
    expect(() => validateBlockDefinitions('my-plugin', JSON.stringify([
      { id: 'my-plugin/hero', name: 'Hero' },
    ]))).not.toThrow()

    expect(() => validateBlockDefinitions('my-plugin', JSON.stringify([
      { id: 'other-plugin/hero', name: 'Hero' },
    ]))).toThrow(/must start with "my-plugin\/"/)

    expect(() => validateBlockDefinitions('my-plugin', '{"not":"array"}')).toThrow(/JSON array/)
  })

  it('detects stale dist/plugin.json against manifest', () => {
    expect(() => assertDistMatchesManifest(
      { id: 'my-plugin', version: '1.1.0' },
      { id: 'my-plugin', version: '1.0.0' },
    )).toThrow(/out of date/)

    expect(() => assertDistMatchesManifest(
      { id: 'my-plugin', version: '1.1.0' },
      { id: 'my-plugin', version: '1.1.0' },
    )).not.toThrow()
  })
})
