// Vitest shim for `nitropack/runtime`: delegates to the globalThis test doubles
// set up by tests/helpers/globals.ts or individual unit tests so production server
// code can use explicit imports (required for Nuxt 5 / Nitro v3) while tests keep
// their existing globalThis fixtures.

type AnyFn = (...args: unknown[]) => unknown

const g = globalThis as Record<string, unknown>

function forward(name: string, fallback: AnyFn): AnyFn {
  return (...args: unknown[]) =>
    typeof g[name] === 'function' ? (g[name] as AnyFn)(...args) : fallback(...args)
}

export const useEvent = forward('useEvent', () => undefined)
export const useRuntimeConfig = forward('useRuntimeConfig', () => ({ public: {} }))
export const useStorage = forward('useStorage', () => ({
  getItem: async () => null,
  setItem: async () => {},
  removeItem: async () => {},
  getKeys: async () => [],
}))
export const defineTask = forward('defineTask', (task: unknown) => task)
export const defineNitroPlugin = forward('defineNitroPlugin', (plugin: unknown) => plugin)
export const defineCachedEventHandler = forward('defineCachedEventHandler', (fn: unknown) => fn)
export const defineCachedFunction = forward('defineCachedFunction', (fn: unknown) => fn)
