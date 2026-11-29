// Emitted .d.ts and build-output tests for @ibubbl/dialer-server (run on
// dist/ after `npm run build`): the public API is pinned by a snapshot (a
// change needs a changeset), and the build stays Node-only and server-only.

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, test } from 'vitest'

const distUrl = (file: string) => new URL(`../../dist/${file}`, import.meta.url)
const dist = (file: string) => readFileSync(distUrl(file), 'utf8')
const SERVER_ONLY = '@ibubbl/dialer-server is server-only: it uses your API key'

describe('@ibubbl/dialer-server emitted types', () => {
  const dts = dist('index.d.ts')

  test('ESM and CJS declarations are the same', () => {
    expect(dist('index.d.cts')).toBe(dts)
  })

  test('no vendor name, nothing internal', () => {
    expect(dts).not.toMatch(/twilio/i)
    for (const name of ['apiRequest', 'resolveServerOptions', 'parseRetryAfter', 'SeenIds', 'readPage', 'ResolvedServerOptions']) {
      expect(dts, name).not.toMatch(new RegExp(`\\b${name}\\b`))
    }
  })

  test('the exported names', () => {
    const names = [...dts.matchAll(/^export (?:type )?\{([^}]*)\}/gm)].flatMap((m) => (m[1] ?? '').split(',').map((s) => s.trim()).filter(Boolean)).sort()
    expect(names).toEqual([
      'DEFAULT_API_BASE_URL', 'EventFeedClient', 'EventFeedOptions', 'FEED_EVENT_TYPES', 'FeedEvent', 'FeedEventType', 'FeedPage',
      'FetchFunction', 'IbubblApiError', 'MintTokenOptions', 'MintTokenRequest', 'MintTokenResponse', 'ServerOptions', 'mintToken',
    ])
  })

  test('types come from @ibubbl/dialer-protocol only', () => {
    expect([...new Set([...dts.matchAll(/from '([^']+)'/g)].map((m) => m[1]))]).toEqual(['@ibubbl/dialer-protocol'])
  })

  test('public API snapshot (every exported name and signature)', async () => {
    await expect(dts).toMatchFileSnapshot('./__snapshots__/dialer-server.d.ts.snap')
  })
})

describe('@ibubbl/dialer-server build output', () => {
  for (const file of ['index.js', 'index.cjs']) {
    test(`${file} imports only @ibubbl/dialer-protocol and uses no browser global`, () => {
      const js = dist(file)
      const specifiers = [...js.matchAll(/(?:from |require\()["']([^"']+)["']/g)].map((m) => m[1])
      expect([...new Set(specifiers)]).toEqual(['@ibubbl/dialer-protocol'])
      expect(js).not.toMatch(/\b(window|document|localStorage|sessionStorage|navigator)\b/)
    })
  }

  test('the built browser stub throws at import (ESM and CJS)', async () => {
    await expect(import(distUrl('browser-stub.js').href)).rejects.toThrow(SERVER_ONLY)
    const require = createRequire(import.meta.url)
    expect(() => require(distUrl('browser-stub.cjs').pathname)).toThrow(SERVER_ONLY)
  })
})
