import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineConfig } from 'tsup'

/** Every sourcemap under dist/ keeps its mappings and file list but not the
 *  source text itself, so the published package doesn't ship our source.
 *  Done after the build: tsup's tree-shaking pass rebuilds the maps, so an
 *  esbuild option alone would leave the key behind (as nulls). Recursive,
 *  so a future split or nested entry is covered too. */
async function stripSourcesContent(dir: string): Promise<void> {
  const files = await readdir(dir, { recursive: true })
  for (const file of files) {
    if (!file.endsWith('.map')) continue
    const path = join(dir, file)
    const map = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    if (!('sourcesContent' in map)) continue
    delete map['sourcesContent']
    await writeFile(path, JSON.stringify(map))
  }
}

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
  // npm runs the build in packages/dialer-react, so dist is relative to it.
  onSuccess: () => stripSourcesContent('dist'),
  // The hooks run only in the browser: Next.js (RSC) needs this at the top of the bundle.
  banner: { js: "'use client'" },
})
