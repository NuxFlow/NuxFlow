import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: {
    alias: [
      { find: '@nuxflow/db/schema', replacement: resolve(import.meta.dirname, '../../packages/db/src/schema/index.ts') },
      { find: '@nuxflow/db/queries', replacement: resolve(import.meta.dirname, '../../packages/db/src/queries/index.ts') },
      { find: '@nuxflow/db/roles', replacement: resolve(import.meta.dirname, '../../packages/db/src/roles.ts') },
      { find: '@nuxflow/db', replacement: resolve(import.meta.dirname, '../../packages/db/src/index.ts') },
      // Nuxt's alias for shared/ — app code must use it (a relative import of shared/lib
      // from app/utils breaks the production build).
      { find: '#shared', replacement: resolve(import.meta.dirname, 'shared') },
      // Forward explicit `h3` / `nitropack/runtime` server imports to globalThis test doubles.
      { find: /^h3$/, replacement: resolve(import.meta.dirname, 'tests/helpers/h3-stub.ts') },
      { find: /^nitropack\/runtime$/, replacement: resolve(import.meta.dirname, 'tests/helpers/nitropack-runtime-stub.ts') },
    ],
  },
  test: {
    name: 'integration',
    globals: true,
    environment: 'node',
    // Each suite runs in its own fork with a UUID-named temp SQLite DB (tests/helpers/db.ts),
    // so parallel forks are safe; capping workers avoids saturating CI / E-cores.
    pool: 'forks',
    maxWorkers: process.env.CI ? 4 : 6,
    include: ['tests/integration/**/*.test.ts'],
    setupFiles: ['tests/helpers/globals.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'lcov'],
      reportsDirectory: 'coverage/integration',
      include: ['server/**'],
      exclude: ['**/*.d.ts', 'server/assets/**', 'server/stubs/**'],
    },
  },
})
