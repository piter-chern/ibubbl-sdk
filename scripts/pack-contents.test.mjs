// checkPackedFiles on hand-built extracted packages: each branch of the
// tarball scan (maps, inline maps, provider strings, the counted allowlist,
// the adapter-module guard) fails and passes where it should.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { checkPackedFiles, PROVIDER_ALLOWED } from './pack-contents.mjs'

const dirs = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** An extracted package directory holding `files` (path → content). */
function pkg(files) {
  const dir = mkdtempSync(join(tmpdir(), 'pack-contents-'))
  dirs.push(dir)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), content)
  }
  return dir
}

const clean = {
  'package.json': '{"name":"@ibubbl/dialer-protocol"}',
  'dist/index.js': '// src/errors.ts\nexport const a = 1;\n//# sourceMappingURL=index.js.map\n',
  'dist/index.js.map': JSON.stringify({ version: 3, sources: ['../src/errors.ts'], names: [], mappings: 'AAAA' }),
}

// The dialer bundle as esbuild lays it out: each module behind its `// src/` marker.
const bundle = [
  '// src/api/dialer.ts',
  'var x = 1;',
  '// src/transport/voice-engine/engine-log.ts',
  'var PROVIDER_PREFIX = /\\[TwilioVoice\\]/g;',
  'var PROVIDER_HOST = /\\b(?:(?:https?|wss?):\\/\\/)?[\\w.-]*\\btwilio\\.com(?::\\d+)?/g;',
  'var PROVIDER_NAME = /twilio/gi;',
  '// src/transport/voice-engine/engine-transport.ts',
  "var loadRealSdk = async () => await import('@twilio/voice-sdk');",
  '// src/engine/engine.ts',
  'var y = 2;',
].join('\n')
const dialer = {
  'package.json': '{"name":"@ibubbl/dialer","dependencies":{"@twilio/voice-sdk":"2.18.3"}}',
  'dist/index.js': bundle,
  'dist/index.cjs': bundle,
  'dist/index.js.map': JSON.stringify({ version: 3, sources: ['../src/transport/voice-engine/engine-log.ts'], names: [], mappings: 'AAAA' }),
}

describe('checkPackedFiles', () => {
  test('a clean package passes', () => {
    expect(checkPackedFiles('@ibubbl/dialer-protocol', pkg(clean))).toEqual([])
  })

  test('the dialer passes with its allowlist matched exactly, inside the adapter', () => {
    expect(checkPackedFiles('@ibubbl/dialer', pkg(dialer))).toEqual([])
  })

  test('a binary file is read without throwing', () => {
    const dir = pkg({ ...clean, 'dist/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x80]) })
    expect(checkPackedFiles('@ibubbl/dialer-protocol', dir)).toEqual([])
  })

  test.each([
    ['an array', ['export const a = 1']],
    ['nulls', [null]],
  ])('a map with sourcesContent as %s fails', (_label, sourcesContent) => {
    const dir = pkg({ ...clean, 'dist/index.js.map': JSON.stringify({ version: 3, sources: ['../src/errors.ts'], sourcesContent, mappings: 'AAAA' }) })
    expect(checkPackedFiles('@ibubbl/dialer-protocol', dir)).toEqual([
      '@ibubbl/dialer-protocol: dist/index.js.map: source map carries sourcesContent (strip it in tsup.config.ts onSuccess)',
    ])
  })

  test('a map nested deeper than dist/ is checked too', () => {
    const dir = pkg({ ...clean, 'dist/chunks/a.js.map': JSON.stringify({ version: 3, sourcesContent: ['x'], mappings: '' }) })
    expect(checkPackedFiles('@ibubbl/dialer-protocol', dir)).toEqual([
      '@ibubbl/dialer-protocol: dist/chunks/a.js.map: source map carries sourcesContent (strip it in tsup.config.ts onSuccess)',
    ])
  })

  test('a map that does not parse fails', () => {
    const dir = pkg({ ...clean, 'dist/index.js.map': '{"version":3,' })
    expect(checkPackedFiles('@ibubbl/dialer-protocol', dir)).toEqual(['@ibubbl/dialer-protocol: dist/index.js.map: source map does not parse'])
  })

  test('an inline data: source map fails', () => {
    const dir = pkg({ ...clean, 'dist/index.js': 'export const a = 1;\n//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozfQ==\n' })
    expect(checkPackedFiles('@ibubbl/dialer-protocol', dir)).toEqual(['@ibubbl/dialer-protocol: dist/index.js: inline data: source map'])
  })

  test.each(['Twilio', 'TWILIO', 'CallSid', 'callsid'])('%s outside the allowlist fails, with where it is', (word) => {
    const dir = pkg({ ...clean, 'README.md': `# Protocol\n\nBuilt on ${word}.\n` })
    const problems = checkPackedFiles('@ibubbl/dialer-protocol', dir)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(new RegExp(`^@ibubbl/dialer-protocol: README\\.md: provider string "${word}" at 21: .*Built on ${word}`))
  })

  test('twiliocdn is reported under both terms', () => {
    const dir = pkg({ ...clean, 'dist/index.d.ts': 'export type Host = "sdk.twiliocdn.com"\n' })
    const problems = checkPackedFiles('@ibubbl/dialer-protocol', dir)
    expect(problems.map((p) => p.split(' at ')[0])).toEqual([
      '@ibubbl/dialer-protocol: dist/index.d.ts: provider string "twilio"',
      '@ibubbl/dialer-protocol: dist/index.d.ts: provider string "twiliocdn"',
    ])
  })

  test('a .map is searched too (sources, names)', () => {
    const dir = pkg({ ...clean, 'dist/index.js.map': JSON.stringify({ version: 3, sources: ['../src/twilio-adapter.ts'], names: [], mappings: '' }) })
    expect(checkPackedFiles('@ibubbl/dialer-protocol', dir)[0]).toMatch(/dist\/index\.js\.map: provider string "twilio"/)
  })

  test('an allowed snippet occurring twice fails (widened)', () => {
    // Still inside engine-log.ts, so only the count is wrong.
    const dir = pkg({ ...dialer, 'dist/index.js': bundle.replace('var PROVIDER_NAME = /twilio/gi;', 'var PROVIDER_NAME = /twilio/gi;\nvar AGAIN = /twilio/gi;') })
    expect(checkPackedFiles('@ibubbl/dialer', dir)).toEqual([
      '@ibubbl/dialer: dist/index.js: allowlist expects 1× "/twilio/gi" (L21: engine-log.ts rewrites any other mention of the provider), found 2',
    ])
  })

  test('an allowed snippet occurring zero times fails (stale)', () => {
    const dir = pkg({ ...dialer, 'dist/index.cjs': bundle.replace('var PROVIDER_NAME = /twilio/gi;', '') })
    expect(checkPackedFiles('@ibubbl/dialer', dir)).toEqual([
      '@ibubbl/dialer: dist/index.cjs: allowlist expects 1× "/twilio/gi" (L21: engine-log.ts rewrites any other mention of the provider), found 0',
    ])
  })

  test('an allowlisted file missing from the tarball fails (stale)', () => {
    const { 'dist/index.cjs': _gone, ...rest } = dialer
    expect(checkPackedFiles('@ibubbl/dialer', pkg(rest))).toEqual([
      '@ibubbl/dialer: dist/index.cjs: allowlisted in PROVIDER_ALLOWED but not in the tarball (stale entry)',
    ])
  })

  test('an allowed snippet outside the adapter module fails', () => {
    const moved = bundle.replace('// src/transport/voice-engine/engine-transport.ts', '// src/engine/create.ts')
    const problems = checkPackedFiles('@ibubbl/dialer', pkg({ ...dialer, 'dist/index.js': moved }))
    expect(problems[0]).toBe(
      `@ibubbl/dialer: dist/index.js: "import('@twilio/voice-sdk')" is in src/engine/create.ts, not under src/transport/voice-engine/`,
    )
    expect(problems.slice(1).every((p) => p.startsWith('@ibubbl/dialer: dist/index.js: provider string "twilio"'))).toBe(true)
  })

  test('an allowed snippet with no module marker before it fails closed', () => {
    const unmarked = bundle.replace(/^\/\/ src\/.*$/gm, '')
    const problems = checkPackedFiles('@ibubbl/dialer', pkg({ ...dialer, 'dist/index.js': unmarked }))
    expect(problems.filter((p) => p.includes('no // src/ module marker'))).toHaveLength(4)
  })

  test("the dialer's allowlist does not apply to another package", () => {
    const dir = pkg({ ...clean, 'dist/index.js': bundle })
    const problems = checkPackedFiles('@ibubbl/dialer-protocol', dir)
    expect(problems).toHaveLength(4)
    expect(problems.every((p) => p.startsWith('@ibubbl/dialer-protocol: dist/index.js: provider string'))).toBe(true)
  })

  test('the allowlist names only @ibubbl/dialer, each entry with a count and a reason', () => {
    expect(Object.keys(PROVIDER_ALLOWED)).toEqual(['@ibubbl/dialer'])
    for (const rules of Object.values(PROVIDER_ALLOWED['@ibubbl/dialer'])) {
      for (const r of rules) expect(r.count >= 1 && /^(N1|L21): /.test(r.why)).toBe(true)
    }
  })
})
