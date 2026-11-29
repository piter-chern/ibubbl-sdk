// @ibubbl/dialer-server is server-only: a browser bundle resolves the
// `browser` export condition (listed first) or the legacy `browser` field to
// a stub that throws at import, so the API key code never ships to a page.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

const SERVER_ONLY = '@ibubbl/dialer-server is server-only: it uses your API key'

describe('the browser stub', () => {
  test('importing it throws the server-only error', async () => {
    await expect(import('../src/browser-stub.js')).rejects.toThrow(SERVER_ONLY)
  })

  test('package.json sends browser bundlers to it: the `browser` condition comes first, plus the legacy field', () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')) as {
      exports: Record<string, Record<string, unknown>>; browser: string; engines: Record<string, string>; dependencies: Record<string, string>
    }
    const dot = pkg.exports['.']!
    expect(Object.keys(dot)[0]).toBe('browser')
    expect(JSON.stringify(dot['browser'])).toContain('browser-stub')
    expect(pkg.browser).toBe('./dist/browser-stub.js')
    expect(pkg.engines['node']).toBe('>=22.14')
    expect(Object.keys(pkg.dependencies)).toEqual(['@ibubbl/dialer-protocol'])
  })
})
