// npm run check:pack — for every workspace package: publint, attw on the
// packed tarball, npm pack --dry-run, that the package can be published
// at all (not private, and named in the publish workflow), and what the
// tarball contains (scripts/pack-contents.mjs: no source in source maps, no
// provider strings outside the voice engine adapter). Runs after
// `npm run build`.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkPackedFiles } from './pack-contents.mjs'

const root = new URL('..', import.meta.url).pathname
const { workspaces } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const bin = (name) => join(root, 'node_modules', '.bin', name)
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: 'inherit' })

// Packages that hand the app objects from another package (Dialer, Call,
// error classes) must share the app's copy of it: a peer, never a
// dependency, or two copies break instanceof.
const PEERS = { '@ibubbl/dialer-react': ['@ibubbl/dialer', 'react'] }
function checkPeers(name, packed) {
  for (const dep of PEERS[name] ?? []) {
    if (packed.dependencies?.[dep] || !packed.peerDependencies?.[dep]) {
      throw new Error(`${name}: ${dep} must be a peerDependency (and not a dependency) in the packed package.json`)
    }
  }
}

// `npm publish` refuses a private package (EPRIVATE), but `npm publish
// --dry-run` and `npm pack` both accept one and print success, so nothing
// else in CI notices until the real publish (first-integrator review F1).
// Check the PACKED package.json, which is what npm publish reads.
function checkPublishable(name, packed) {
  if (packed.private) {
    throw new Error(`${name}: the packed package.json has "private": ${JSON.stringify(packed.private)}, so npm publish would refuse it (EPRIVATE)`)
  }
}

// The publish workflow names its packages one by one; a package missing there
// passes every check here and is still never released.
const publishYml = readFileSync(join(root, '.github', 'workflows', 'publish.yml'), 'utf8')
const published = new Set(
  publishYml.split('\n')
    .filter((line) => /^\s*-?\s*run:\s*npm publish\b/.test(line))
    .flatMap((line) => [...line.matchAll(/--workspace[= ](\S+)/g)].map((m) => m[1])),
)

let failed = false
// examples/* are workspaces too (so they build against these packages), but never published.
for (const ws of workspaces.filter((w) => w.startsWith('packages/'))) {
  const dir = join(root, ws)
  const { name } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  console.log(`\n=== ${name} (${ws})`)
  const out = mkdtempSync(join(tmpdir(), 'ibubbl-pack-'))
  try {
    run(bin('publint'), ['--strict'], dir)
    run('npm', ['pack', '--dry-run'], dir)
    const file = execFileSync('npm', ['pack', '--silent', '--pack-destination', out], { cwd: dir, encoding: 'utf8' }).trim().split('\n').pop()
    // A Node-only package has no browser build to check; attw's profile says so.
    const profile = name === '@ibubbl/dialer-server' ? ['--profile', 'node16'] : []
    run(bin('attw'), [join(out, file), '--format', 'table-flipped', ...profile], dir)
    const packed = JSON.parse(execFileSync('tar', ['-xOzf', join(out, file), 'package/package.json'], { encoding: 'utf8' }))
    checkPublishable(name, packed)
    checkPeers(name, packed)
    // The published files themselves: unpack the tarball and scan every file.
    const unpacked = join(out, 'unpacked')
    mkdirSync(unpacked)
    execFileSync('tar', ['-xzf', join(out, file), '-C', unpacked])
    const problems = checkPackedFiles(name, join(unpacked, 'package'))
    if (problems.length > 0) throw new Error(`the tarball's contents:\n  ${problems.join('\n  ')}`)
    if (!published.has(ws)) {
      throw new Error(`${name}: .github/workflows/publish.yml never publishes ${ws} (no --workspace ${ws} on its npm publish line)`)
    }
  } catch (err) {
    failed = true
    console.error(`check:pack FAILED for ${name}: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}
process.exit(failed ? 1 : 0)
