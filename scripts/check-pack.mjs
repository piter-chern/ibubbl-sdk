// npm run check:pack — for every workspace package: publint, attw on the
// packed tarball, and npm pack --dry-run. Runs after `npm run build`.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
    checkPeers(name, JSON.parse(execFileSync('tar', ['-xOzf', join(out, file), 'package/package.json'], { encoding: 'utf8' })))
  } catch (err) {
    failed = true
    console.error(`check:pack FAILED for ${name}: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}
process.exit(failed ? 1 : 0)
