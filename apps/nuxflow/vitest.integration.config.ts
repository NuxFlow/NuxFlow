import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: {
    alias: {
      '@nuxflow/db/schema': resolve(import.meta.dirname, '../../packages/db/src/schema/index.ts'),
      '@nuxflow/db/queries': resolve(import.meta.dirname, '../../packages/db/src/queries/index.ts'),
      '@nuxflow/db/roles': resolve(import.meta.dirname, '../../packages/db/src/roles.ts'),
      '@nuxflow/db': resolve(import.meta.dirname, '../../packages/db/src/index.ts'),
      // Nuxt's alias for shared/ — app code must use it (a relative import of shared/lib
      // from app/utils breaks the production build).
      '#shared': resolve(import.meta.dirname, 'shared'),
    },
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
