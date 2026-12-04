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
      'AllowanceCounter', 'AllowanceLine', 'AllowanceLineState', 'AudioBlockedError', 'AudioDevice', 'AudioDevices', 'AudioInfo',
      'CALL_WARNINGS', 'Call', 'CallAllowance',
      'CallClosedInfo', 'CallDirection', 'CallEvents', 'CallLimitReachedError', 'CallOptions', 'CallOwnedElsewhereError',
      'CallSnapshot', 'CallState', 'CallWarningName', 'CloseReason', 'ConversationLine', 'DIALER_ERRORS', 'DIALER_WARNINGS', 'Dialer',
      'DialerError', 'DialerErrorCode', 'DialerErrorInfo', 'DialerEvents', 'DialerLine', 'DialerLogEntry', 'DialerLogLevel', 'DialerLogger',
      'DialerOptions', 'DialerSnapshot', 'DialerStatus', 'DialerWarningName', 'LimitReachedInfo', 'LineCandidate',
      'LinePreview', 'LiveCall', 'PreviewLine', 'RateLimitedError', 'TokenRefreshFailedInfo', 'TokenRequest', 'TokenRequestReason',
      'TokenResponse', 'WarningInfo',
    ])
  })

  test('public API snapshot (every exported name and signature)', async () => {
    await expect(dts).toMatchFileSnapshot('./__snapshots__/dialer.d.ts.snap')
  })
})

describe('@ibubbl/dialer-protocol emitted types', () => {
  const dts = dist('protocol', 'index.d.ts')

  test('no vendor name at all: Twilio codes and fields left the protocol before 0.1.0', () => {
    expect(dts).not.toMatch(/twilio/i)
    expect(dts).not.toMatch(/\b(20|31|53)\d{3}\b/)
    for (const gone of ['errorForTwilio', 'isCallOutcomeCode', 'twilio_code', 'twilioCode']) expect(dts, gone).not.toContain(gone)
    expect(dts).toContain("type CallErrorCause = 'busy' | 'no_answer' | 'hangup_unclear' | 'failed'")
  })

  test('public API snapshot', async () => {
    await expect(dts).toMatchFileSnapshot('./__snapshots__/protocol.d.ts.snap')
  })
})
