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

let failed = false
for (const ws of workspaces) {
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
  } catch {
    failed = true
    console.error(`check:pack FAILED for ${name}`)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}
process.exit(failed ? 1 : 0)
