// The React bindings must share the app's one copy of @ibubbl/dialer: a
// second copy (an exact `dependencies` pin that differs from the app's)
// would break `instanceof CallLimitReachedError` and friends. So
// @ibubbl/dialer is a peer ('^0.x' in the repo; `changeset version` turns it
// into '^<version>', and the linked changeset keeps the versions in step) and a devDependency for the workspace.
// check:pack asserts the same on the packed tarball.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

type Pkg = { version: string; dependencies?: Record<string, string>; peerDependencies?: Record<string, string>; devDependencies?: Record<string, string> }
const read = (dir: string): Pkg => JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', dir, 'package.json'), 'utf8')) as Pkg // (happy-dom replaces URL)

describe('@ibubbl/dialer-react package.json', () => {
  const pkg = read('dialer-react')
  const dialer = read('dialer')

  test('@ibubbl/dialer is a peer, never a regular dependency', () => {
    expect(pkg.dependencies?.['@ibubbl/dialer']).toBeUndefined()
    expect(Object.keys(pkg.dependencies ?? {})).toEqual([])
    // '^0.x' in the repo; `changeset version` rewrites it to '^<new version>' in step with the dialer.
    expect(['^0.x', `^${dialer.version}`]).toContain(pkg.peerDependencies?.['@ibubbl/dialer'])
    expect(dialer.version.startsWith('0.')).toBe(true) // revisit the range at 1.0
  })

  test('the workspace devDependency is the dialer\'s own version', () => {
    expect(pkg.devDependencies?.['@ibubbl/dialer']).toBe(dialer.version)
  })

  test('react is a peer for 18 and 19 (CI runs these tests on both)', () => {
    expect(pkg.peerDependencies?.['react']).toBe('^18.0.0 || ^19.0.0')
  })
})

describe('the React these tests run on', () => {
  // CI's react-18 job installs react@18.3 over the workspace's 19 and sets EXPECT_REACT_MAJOR=18,
  // so a job that silently ran on 19 fails here.
  test('is the major CI asked for (19 by default)', async () => {
    const { version } = await import('react')
    const { version: domVersion } = await import('react-dom')
    const want = process.env['EXPECT_REACT_MAJOR'] ?? '19'
    expect(version.split('.')[0]).toBe(want)
    expect(domVersion).toBe(version)
  })
})
