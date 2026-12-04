// npm run docs (after typedoc): turns TypeDoc's markdown in docs/api into
// pages for the Mintlify docs site (docs.ibubbl.com), in
// docs/mintlify/sdk-reference, plus docs/mintlify/navigation.json (the
// docs.json group to paste). Copy both into ibubbl-docs in the docs PR.
//
// Each page gets a frontmatter title (its first heading, which is then
// dropped), `@ibubbl/` leaves the paths (`@ibubbl/dialer/classes/Dialer.md`
// → `/sdk-reference/dialer/classes/Dialer`), README.md becomes index.mdx,
// and every relative .md link becomes a site route. A link that points at a
// page TypeDoc didn't write fails the script.
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, relative } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const SRC = join(root, 'docs', 'api')
const OUT = join(root, 'docs', 'mintlify')
const BASE = 'sdk-reference'

/** Package folders, in the order the navigation lists them. @ibubbl/dialer-protocol
 *  is internal: typedoc.json leaves it out, and the overview says so. */
const PACKAGES = ['dialer', 'dialer-react', 'dialer-server']
/** Appended to the overview page (sdk-reference/index). */
const INTERNAL_NOTE = '`@ibubbl/dialer-protocol` is an internal dependency; its public types are re-exported by `@ibubbl/dialer` and `@ibubbl/dialer-server`.'
/** Page kinds inside a package, in navigation order, with their group names. */
const KINDS = [['classes', 'Classes'], ['functions', 'Functions'], ['type-aliases', 'Types'], ['variables', 'Constants']]

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : [path]
  })
}

/** docs/api-relative .md path → site route (no leading slash, no extension). */
function route(mdPath) {
  let p = mdPath.replace(/^@ibubbl\//, '').replace(/\.md$/, '')
  if (p === 'README') return `${BASE}/index`
  p = p.replace(/(^|\/)README$/, '$1index')
  return `${BASE}/${p}`
}

const pages = files(SRC).filter((f) => f.endsWith('.md')).map((f) => relative(SRC, f).split('\\').join('/'))
const known = new Set(pages.map(route))
const problems = []

rmSync(OUT, { recursive: true, force: true })
for (const page of pages) {
  const text = readFileSync(join(SRC, page), 'utf8')
  const lines = text.split('\n')
  const h1 = lines.findIndex((l) => l.startsWith('# '))
  if (h1 === -1) {
    problems.push(`${page}: no "# " heading for the title`)
    continue
  }
  const title = lines[h1].slice(2).replace(/\\</g, '<').replace(/\\>/g, '>').replace(/\\/g, '').trim()
  const body = [...lines.slice(0, h1), ...lines.slice(h1 + 1)].join('\n').replace(/^\s+/, '')

  const linked = body.replace(/\]\((?!https?:|mailto:|#)([^)\s#]+\.md)(#[^)\s]*)?\)/g, (_m, target, hash = '') => {
    const resolved = posix.normalize(posix.join(posix.dirname(page), target))
    const to = route(resolved)
    if (!known.has(to)) problems.push(`${page}: link to ${target} (${resolved}) has no page`)
    return `](/${to}${hash.toLowerCase()})`
  })

  const out = join(OUT, `${route(page)}.mdx`)
  mkdirSync(dirname(out), { recursive: true })
  const note = route(page) === `${BASE}/index` ? `\n${INTERNAL_NOTE}\n` : ''
  writeFileSync(out, `---\ntitle: ${JSON.stringify(title)}\n---\n\n${linked.replace(/\s*$/, '\n')}${note}`)
}

// The docs.json navigation group: the overview, then one group per package.
const nav = { group: 'SDK reference', pages: [`${BASE}/index`] }
for (const pkg of PACKAGES) {
  const index = `${BASE}/${pkg}/index`
  if (!known.has(index)) {
    problems.push(`package ${pkg}: no index page`)
    continue
  }
  const group = { group: `@ibubbl/${pkg}`, pages: [index] }
  for (const [kind, name] of KINDS) {
    const prefix = `${BASE}/${pkg}/${kind}/`
    const inKind = [...known].filter((r) => r.startsWith(prefix)).sort((a, b) => a.localeCompare(b))
    if (inKind.length) group.pages.push({ group: name, pages: inKind })
  }
  nav.pages.push(group)
}
const listed = JSON.stringify(nav).match(/"sdk-reference\/[^"]+"/g)?.length ?? 0
if (listed !== known.size) problems.push(`navigation lists ${listed} pages, TypeDoc wrote ${known.size}`)

if (problems.length) {
  console.error('mintlify-reference:\n' + problems.map((p) => `  - ${p}`).join('\n'))
  process.exit(1)
}
writeFileSync(join(OUT, 'navigation.json'), JSON.stringify(nav, null, 2) + '\n')
console.log(`mintlify-reference: ${known.size} pages → docs/mintlify/${BASE}, navigation → docs/mintlify/navigation.json`)
