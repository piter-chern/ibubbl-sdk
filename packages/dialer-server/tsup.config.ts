import { defineConfig } from 'tsup'

// eslint-disable-next-line import-x/no-default-export -- tsup reads the default export
export default defineConfig({
  entry: ['src/index.ts', 'src/browser-stub.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  treeshake: true,
  splitting: false,
  tsconfig: 'tsconfig.build.json',
})
