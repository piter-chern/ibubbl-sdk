// What the public documentation may not say (task 518, run by check:doc-leaks
// on the built .d.ts files, the generated reference and the READMEs): no
// internal ticket numbers, plan sections, migrations, internal routes, ported-
// from notes or the voice provider's name, and no page of the internal
// @ibubbl/dialer-protocol package in the reference.
// Pure: reads the given directories, returns the problems found.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

/** The patterns, each with why it is banned. */
export const LEAK_PATTERNS = [
  // A ticket (#457, #466/#476), but not an HTML entity (&#123;) or a numbered
  // heading anchor (#10-errors). A 2-3 digit hex colour (#333) would match
  // too; none can appear in these targets, which carry no CSS.
  { re: /(?<![&\w])#\d{2,}(?![\w-])/, why: 'an internal ticket number' },
  { re: /migration/i, why: 'a database migration' },
  { re: /\/embed\//, why: 'an internal /embed/ route' },
  { re: /twilio/i, why: 'the voice provider' },
  { re: /§/, why: 'an internal plan section' },
  { re: /embed-dialer/i, why: 'an internal source file' },
  { re: /ported from/i, why: 'an internal porting note' },
  { re: /origin\/main/, why: 'an internal commit reference' },
]

/** Every hit of LEAK_PATTERNS in `text`, as { line, why, match }. */
export function scanText(text) {
  const hits = []
  text.split('\n').forEach((line, i) => {
    for (const { re, why } of LEAK_PATTERNS) {
      const m = line.match(re)
      if (m) hits.push({ line: i + 1, why, match: m[0] })
    }
  })
  return hits
}

/** Every file under `dir` (skipping node_modules), or [] when it is missing. */
function files(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules') return []
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : [path]
  })
}

/** The published packages, by folder. */
export const PACKAGES = ['protocol', 'dialer', 'dialer-react', 'dialer-server']

/** The target groups. Each must find files (an empty group fails, so the check
 *  can never pass because a build or `npm run docs` didn't run first). */
export const GROUPS = {
  dts: {
    hint: 'run `npm run build` first',
    parts: (root) => PACKAGES.map((p) => ({
      name: `packages/${p}/dist`,
      files: files(join(root, 'packages', p, 'dist')).filter((f) => /\.d\.c?ts$/.test(f)),
    })),
  },
  reference: {
    hint: 'run `npm run docs` first',
    parts: (root) => [{ name: 'docs/mintlify/sdk-reference', files: files(join(root, 'docs', 'mintlify', 'sdk-reference')).filter((f) => f.endsWith('.mdx')) }],
  },
  readmes: {
    hint: 'the READMEs are missing',
    parts: (root) => [
      { name: 'README.md', files: [join(root, 'README.md')].filter((f) => existsSync(f)) },
      ...PACKAGES.map((p) => ({ name: `packages/${p}/README.md`, files: [join(root, 'packages', p, 'README.md')].filter((f) => existsSync(f)) })),
    ],
  },
}

/** Scans the `only` groups (default: all) under `root`. Returns
 *  { problems: string[], scanned: number }. */
export function checkDocLeaks(root, only = Object.keys(GROUPS)) {
  const problems = []
  let scanned = 0
  for (const group of only) {
    const spec = GROUPS[group]
    if (!spec) {
      problems.push(`unknown group "${group}" (known: ${Object.keys(GROUPS).join(', ')})`)
      continue
    }
    for (const part of spec.parts(root)) {
      if (part.files.length === 0) {
        problems.push(`${group}: nothing to scan in ${part.name} (${spec.hint})`)
        continue
      }
      for (const file of part.files) {
        scanned += 1
        const rel = relative(root, file).split(sep).join('/')
        if (group === 'reference' && rel.includes('/dialer-protocol/')) {
          problems.push(`${rel}: a page of the internal @ibubbl/dialer-protocol package`)
        }
        const text = readFileSync(file, 'utf8')
        if (group === 'reference' && text.includes('/sdk-reference/dialer-protocol/')) {
          problems.push(`${rel}: links to an internal @ibubbl/dialer-protocol page`)
        }
        for (const hit of scanText(text)) problems.push(`${rel}:${hit.line}: ${hit.why} ("${hit.match}")`)
      }
    }
  }
  return { problems, scanned }
}
