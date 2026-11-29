// The React bindings must share the app's one copy of @ibubbl/dialer: a
// second copy (an exact `dependencies` pin that differs from the app's)
// would break `instanceof CallLimitReachedError` and friends. So
// @ibubbl/dialer is a peer (^0.1.0, the first release; `changeset version`
// keeps it at ^<dialer version>, and linked versions release both together) and a devDependency for the workspace.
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
    const peer = pkg.peerDependencies?.['@ibubbl/dialer'] ?? ''
    // Before the first release the dialer is 0.0.0 and the peer names that release, ^0.1.0.
    // `changeset version` then rewrites the peer to ^<new dialer version> on every dialer bump
    // (updateInternalDependencies: patch), and a dialer minor (outside ^0.N) releases this package
    // too (linked versions): one 0.x minor of the dialer at a time.
    if (dialer.version === '0.0.0') {
      expect(peer).toBe('^0.1.0')
    } else {
      expect(peer).toBe(`^${dialer.version}`)
    }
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
