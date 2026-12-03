import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url))

// Workspace packages resolve to their sources, so tests never need a build.
const alias = {
  '@ibubbl/dialer-protocol': src('./packages/protocol/src/index.ts'),
  '@ibubbl/dialer': src('./packages/dialer/src/index.ts'),
}

// eslint-disable-next-line import-x/no-default-export -- vitest reads the default export
export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      { resolve: { alias }, test: { name: 'protocol', root: src('./packages/protocol'), include: ['src/**/*.test.ts', 'test/**/*.test.{ts,mjs}'], environment: 'node' } },
      { resolve: { alias }, test: { name: 'dialer', root: src('./packages/dialer'), include: ['src/**/*.test.ts', 'test/**/*.test.ts'], exclude: ['test/dts/**'], environment: 'node' } },
      { resolve: { alias }, test: { name: 'dialer-react', root: src('./packages/dialer-react'), include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'], exclude: ['test/dts/**'], environment: 'happy-dom' } },
      { resolve: { alias }, test: { name: 'dialer-server', root: src('./packages/dialer-server'), include: ['src/**/*.test.ts', 'test/**/*.test.ts'], exclude: ['test/dts/**'], environment: 'node' } },
      // The repo scripts' own logic (check:pack's tarball scan).
      { test: { name: 'scripts', root: src('./scripts'), include: ['**/*.test.mjs'], environment: 'node' } },
      // The token server example: the API key never reaches a response, session_id passes through.
      {
        resolve: { alias: { ...alias, '@ibubbl/dialer-server': src('./packages/dialer-server/src/index.ts') } },
        test: { name: 'example-token-server', root: src('./examples/node-token-server'), include: ['src/**/*.test.ts'], environment: 'node' },
      },
    ],
    passWithNoTests: true,
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.{ts,tsx}'],
      exclude: ['**/*.test.ts', '**/*.test.tsx', '**/index.ts'],
      reporter: ['text-summary', 'json-summary'],
      thresholds: {
        // Plan §6A: the state machines ship with every branch tested.
        'packages/dialer/src/state/**': { branches: 100, functions: 100, lines: 100, statements: 100 },
      },
    },
  },
})
