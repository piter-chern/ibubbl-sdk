import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Emitted .d.ts and build-output tests: they read packages/*/dist, so they run
// after `npm run build` (CI: build → check:pack → test:dts).
// eslint-disable-next-line import-x/no-default-export -- vitest reads the default export
export default defineConfig({
  test: {
    name: 'dts',
    root: fileURLToPath(new URL('.', import.meta.url)),
    include: ['packages/*/test/dts/**/*.test.ts'],
    environment: 'node',
    passWithNoTests: true,
  },
})
