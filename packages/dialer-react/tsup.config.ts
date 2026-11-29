import { defineConfig } from 'tsup'

// eslint-disable-next-line import-x/no-default-export -- tsup reads the default export
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  // No rollup tree-shaking pass: it strips the 'use client' banner (and the entry is three small modules).
  treeshake: false,
  splitting: false,
  tsconfig: 'tsconfig.build.json',
  // The hooks run only in the browser: Next.js (RSC) needs this at the top of the bundle.
  banner: { js: "'use client'" },
})
