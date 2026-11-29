import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/index.ts'],
  outDir: 'bin',
  format: ['esm'],
  target: 'node22',
  clean: true,
  shims: true,
  banner: {
    js: '#!/usr/bin/env node',
  },
})
