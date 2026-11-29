// Emitted .d.ts tests (run on dist/ after `npm run build`): no vendor name
// in the public types, nothing internal leaks, and the public API is pinned
// by a snapshot — a change to it needs a changeset.

import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'

const dist = (pkg: string, file: string) => readFileSync(new URL(`../../../${pkg}/dist/${file}`, import.meta.url), 'utf8')

describe('@ibubbl/dialer emitted types', () => {
  const dts = dist('dialer', 'index.d.ts')
  const dcts = dist('dialer', 'index.d.cts')

  test('ESM and CJS declarations are the same', () => {
    expect(dcts).toBe(dts)
  })

  test('no @twilio anywhere, and no vendor name at all', () => {
    expect(dts).not.toContain('@twilio')
    expect(dts).not.toMatch(/twilio/i)
  })

  test('nothing internal leaks (stripInternal, the test seam, engine classes)', () => {
    for (const name of ['_testing', '_deliver', 'EngineFailure', 'createEngine', 'createEngineCore', 'VoiceTransport', 'DisposalRegistry', 'Platform', 'transitionCall', 'BackendError']) {
      expect(dts, name).not.toMatch(new RegExp(`\\b${name}\\b`))
    }
    // The Call constructor is internal: apps get calls from the Dialer.
    expect(dts).not.toMatch(/class Call \{[^}]*constructor\(/s)
  })

  test('the exported names', () => {
    const names = [...dts.matchAll(/^export (?:type )?\{([^}]*)\}/gm)].flatMap((m) => (m[1] ?? '').split(',').map((s) => s.trim()).filter(Boolean)).sort()
    expect(names).toEqual([
      'AudioBlockedError', 'AudioDevice', 'AudioDevices', 'Call', 'CallAllowance', 'CallClosedInfo', 'CallDirection', 'CallEvents',
      'CallLimitReachedError', 'CallOptions', 'CallOwnedElsewhereError', 'CallSnapshot', 'CallState', 'CloseReason', 'ConversationLine',
      'Dialer', 'DialerError', 'DialerErrorCode', 'DialerEvents', 'DialerLine', 'DialerLogEntry', 'DialerLogLevel', 'DialerLogger',
      'DialerOptions', 'DialerSnapshot', 'DialerStatus', 'LinePreview', 'LiveCall', 'PreviewLine', 'RateLimitedError', 'TokenRequest', 'TokenResponse',
    ])
  })

  test('public API snapshot (every exported name and signature)', async () => {
    await expect(dts).toMatchFileSnapshot('./__snapshots__/dialer.d.ts.snap')
  })
})

describe('@ibubbl/dialer-protocol emitted types', () => {
  const dts = dist('protocol', 'index.d.ts')

  test('only protocol-2\'s two existing vendor names (kept for the dashboard\'s re-export, P4)', () => {
    const hits = [...dts.matchAll(/\w*twilio\w*/gi)].map((m) => m[0])
    expect([...new Set(hits)].sort()).toEqual(['errorForTwilio', 'twilioCode', 'twilio_code'])
    expect(dts).not.toContain('@twilio')
  })

  test('public API snapshot', async () => {
    await expect(dts).toMatchFileSnapshot('./__snapshots__/protocol.d.ts.snap')
  })
})
