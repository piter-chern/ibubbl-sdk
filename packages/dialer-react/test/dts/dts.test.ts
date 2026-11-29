// Emitted .d.ts and build-output tests for @ibubbl/dialer-react (run on dist/
// after `npm run build`): the public API is pinned by a snapshot (a change
// needs a changeset), nothing internal or vendor-specific leaks, and the
// bundle stays a thin client module over the @ibubbl/dialer entry.

import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'

const dist = (file: string) => readFileSync(new URL(`../../dist/${file}`, import.meta.url), 'utf8')

describe('@ibubbl/dialer-react emitted types', () => {
  const dts = dist('index.d.ts')

  test('ESM and CJS declarations are the same', () => {
    expect(dist('index.d.cts')).toBe(dts)
  })

  test('no vendor name, and nothing internal leaks', () => {
    expect(dts).not.toMatch(/twilio/i)
    for (const name of ['DialerContext', 'DialerContextValue', 'useProvidedDialer', 'subscribeTo', '_testing']) {
      expect(dts, name).not.toMatch(new RegExp(`\\b${name}\\b`))
    }
  })

  test('the exported names', () => {
    const names = [...dts.matchAll(/^export (?:type )?\{([^}]*)\}/gm)].flatMap((m) => (m[1] ?? '').split(',').map((s) => s.trim()).filter(Boolean)).sort()
    expect(names).toEqual(['DialerProvider', 'DialerProviderProps', 'DialerState', 'useCall', 'useDialer'])
  })

  test('types come from the @ibubbl/dialer entry and react only', () => {
    const froms = [...dts.matchAll(/from '([^']+)'/g)].map((m) => m[1]).sort()
    expect(froms).toEqual(['@ibubbl/dialer', 'react'])
  })

  test('public API snapshot (every exported name and signature)', async () => {
    await expect(dts).toMatchFileSnapshot('./__snapshots__/dialer-react.d.ts.snap')
  })
})

describe('@ibubbl/dialer-react build output', () => {
  for (const file of ['index.js', 'index.cjs']) {
    test(`${file} starts with 'use client' and imports only react and the @ibubbl/dialer entry`, () => {
      const js = dist(file)
      expect(js.startsWith("'use client'\n")).toBe(true)
      const specifiers = [...js.matchAll(/(?:from |require\()["']([^"']+)["']/g)].map((m) => m[1])
      expect([...new Set(specifiers)].sort()).toEqual(['@ibubbl/dialer', 'react', 'react/jsx-runtime'])
      expect(js).not.toMatch(/twilio/i)
    })
  }
})
