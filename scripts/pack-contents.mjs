// What a packed tarball may contain (audit L22 / N3 / L21, run by check:pack on
// every package's real `npm pack` output, which is what npm publish uploads):
// - no source map carries `sourcesContent` (our source and its comments), and
//   no file carries an inline `data:` source map;
// - the voice provider is named nowhere, except the exact, counted snippets in
//   PROVIDER_ALLOWED below, each inside the voice engine adapter's code.
// Pure: reads the extracted package directory, returns the problems found.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'

/** The audit's search terms, case-insensitive. */
export const PROVIDER_TERMS = [/twilio/gi, /callsid/gi, /twiliocdn/gi]

const ADAPTER = 'src/transport/voice-engine/'

// @ibubbl/dialer bundles the adapter inline (splitting: false), so "the
// adapter chunk" is the adapter's module region in each bundle: esbuild's
// `// src/...` marker before a snippet must name an adapter file.
const DIALER_BUNDLE = [
  { snippet: '/\\[TwilioVoice\\]/g', count: 1, module: ADAPTER, why: "L21: engine-log.ts rewrites the voice SDK's log prefix" },
  { snippet: '\\btwilio\\.com', count: 1, module: ADAPTER, why: "L21: engine-log.ts rewrites the voice SDK's hosts" },
  { snippet: '/twilio/gi', count: 1, module: ADAPTER, why: 'L21: engine-log.ts rewrites any other mention of the provider' },
  { snippet: "import('@twilio/voice-sdk')", count: 1, module: ADAPTER, why: 'N1: the one lazy import of the voice SDK (engine-transport.ts)' },
]

/** Package name → packed path → the only provider snippets allowed there.
 *  Each must occur exactly `count` times: a stale or widened entry fails too. */
export const PROVIDER_ALLOWED = {
  '@ibubbl/dialer': {
    'package.json': [{ snippet: '"@twilio/voice-sdk"', count: 1, why: 'N1: the voice SDK is a dependency (user decision 2026-12-02)' }],
    'dist/index.js': DIALER_BUNDLE,
    'dist/index.cjs': DIALER_BUNDLE,
  },
}

const MARKER = /^[ \t]*\/\/ (src\/\S+)[ \t]*$/gm

/** Every file under `dir`, as paths relative to it with forward slashes. */
function filesUnder(dir) {
  return readdirSync(dir, { recursive: true })
    .filter((p) => statSync(join(dir, p)).isFile())
    .map((p) => p.split(sep).join('/'))
    .sort()
}

/** The esbuild module marker (`// src/...`) nearest before `index`, or null. */
function moduleAt(text, index) {
  let found = null
  for (const m of text.matchAll(MARKER)) {
    if (m.index > index) break
    found = m[1]
  }
  return found
}

const around = (text, index) => JSON.stringify(text.slice(Math.max(0, index - 40), index + 40))

/**
 * The problems in one extracted package (`dir` = the tarball's `package/`).
 * @param {string} name the package name
 * @param {string} dir the extracted package directory
 * @param {typeof PROVIDER_ALLOWED} [allowed]
 * @returns {string[]} one line per problem; empty when the package is clean
 */
export function checkPackedFiles(name, dir, allowed = PROVIDER_ALLOWED) {
  const problems = []
  const rules = allowed[name] ?? {}
  const files = filesUnder(dir)
  for (const path of Object.keys(rules)) {
    if (!files.includes(path)) problems.push(`${path}: allowlisted in PROVIDER_ALLOWED but not in the tarball (stale entry)`)
  }
  for (const path of files) {
    // latin1: every byte decodes, so a binary file can't throw.
    const text = readFileSync(join(dir, path), 'latin1')
    if (path.endsWith('.map')) {
      let map
      try {
        map = JSON.parse(text)
      } catch {
        problems.push(`${path}: source map does not parse`)
      }
      if (map && typeof map === 'object' && Object.hasOwn(map, 'sourcesContent')) {
        problems.push(`${path}: source map carries sourcesContent (strip it in tsup.config.ts onSuccess)`)
      }
    }
    if (/sourceMappingURL=data:/.test(text)) problems.push(`${path}: inline data: source map`)

    const spans = []
    for (const rule of rules[path] ?? []) {
      const at = []
      for (let i = text.indexOf(rule.snippet); i !== -1; i = text.indexOf(rule.snippet, i + rule.snippet.length)) at.push(i)
      if (at.length !== rule.count) {
        problems.push(`${path}: allowlist expects ${rule.count}× ${JSON.stringify(rule.snippet)} (${rule.why}), found ${at.length}`)
      }
      for (const i of at) {
        if (rule.module) {
          const mod = moduleAt(text, i)
          if (!mod?.startsWith(rule.module)) {
            problems.push(`${path}: ${JSON.stringify(rule.snippet)} is in ${mod ?? 'no // src/ module marker'}, not under ${rule.module}`)
            continue
          }
        }
        spans.push([i, i + rule.snippet.length])
      }
    }
    for (const term of PROVIDER_TERMS) {
      for (const m of text.matchAll(term)) {
        const end = m.index + m[0].length
        if (spans.some(([s, e]) => m.index >= s && end <= e)) continue
        problems.push(`${path}: provider string ${JSON.stringify(m[0])} at ${m.index}: ${around(text, m.index)}`)
      }
    }
  }
  return problems.map((p) => `${name}: ${p}`)
}
