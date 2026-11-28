import { expect, test } from 'vitest'
import { callLimitRetryMs } from './allowance.js'
import { isMintTokenResponse } from './wire.js'

const MINT = {
  token: 't_abc.def', session_id: 's1', expires_at: '2026-11-28T00:15:00Z', lines: [{ id: 'l1', number: '+13475550100' }],
  default_line_id: 'l1', inbound: true, max_calls_per_token: 10, allowance: null,
}

test('isMintTokenResponse accepts the PR-1 placeholder shape and refuses anything short of it', () => {
  expect(isMintTokenResponse(MINT)).toBe(true)
  expect(isMintTokenResponse(null)).toBe(false)
  for (const key of ['token', 'session_id', 'expires_at', 'lines', 'default_line_id', 'inbound', 'max_calls_per_token'] as const) {
    const copy: Record<string, unknown> = { ...MINT }
    delete copy[key]
    expect(isMintTokenResponse(copy), key).toBe(false)
  }
  expect(isMintTokenResponse({ ...MINT, token: '' })).toBe(false)
  expect(isMintTokenResponse({ ...MINT, lines: [{ id: 1 }] })).toBe(false)
})

test('callLimitRetryMs: retry_at, 5 s without one, null for other codes', () => {
  const now = Date.UTC(2026, 10, 28, 12, 0, 0)
  expect(callLimitRetryMs({ code: 'call_limit_reached', detail: { retry_at: '2026-11-28T12:00:30Z' } }, now)).toBe(30_000)
  expect(callLimitRetryMs({ code: 'call_limit_reached', detail: { retry_at: '2026-11-28T11:00:00Z' } }, now)).toBe(0)
  expect(callLimitRetryMs({ code: 'call_limit_reached', detail: { retry_at: 'garbage' } }, now)).toBe(5_000)
  expect(callLimitRetryMs({ code: 'call_limit_reached', detail: null }, now)).toBe(5_000)
  expect(callLimitRetryMs({ code: 'rate_limited' }, now)).toBeNull()
})
