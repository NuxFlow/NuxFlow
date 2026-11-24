import { describe, it, expect } from 'vitest'
import { isOwnPluginBlockId } from '../../shared/lib/plugin-types'

describe('isOwnPluginBlockId', () => {
  it("accepts ids under the plugin's own prefix", () => {
    expect(isOwnPluginBlockId('acme-maps', 'acme-maps/map')).toBe(true)
  })

  it("refuses built-in ids, other plugins' ids and the bare prefix", () => {
    expect(isOwnPluginBlockId('acme-maps', 'canvas-hero')).toBe(false)
    expect(isOwnPluginBlockId('acme-maps', 'acme-mapsx/map')).toBe(false)
    expect(isOwnPluginBlockId('acme-maps', 'other/map')).toBe(false)
    expect(isOwnPluginBlockId('acme-maps', 'acme-maps/')).toBe(false)
    expect(isOwnPluginBlockId('acme-maps', 42)).toBe(false)
  })
})
