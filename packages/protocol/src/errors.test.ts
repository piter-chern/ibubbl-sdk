import { describe, expect, test } from 'vitest'
import { DIALER_ERRORS, errorForApi, isDialerErrorCode, microphoneDetail } from './errors.js'

describe('the SDK codes (plan §3 / §6A)', () => {
  test('every code is snake_case', () => {
    for (const code of Object.keys(DIALER_ERRORS)) expect(code).toMatch(/^[a-z]+(_[a-z]+)*$/)
  })

  test.each([
    [422, 'number_suppressed', 'number_suppressed'],
    [422, 'line_not_allowed', 'line_not_allowed'],
    [422, 'line_unusable', 'line_unusable'],
    [409, 'session_mismatch', 'session_mismatch'],
    [409, 'idempotency_key_used', 'idempotency_key_used'],
    [409, 'idempotency_conflict', 'idempotency_conflict'],
    [410, 'attempt_expired', 'attempt_expired'],
    [429, 'token_call_limit', 'token_call_limit'],
    [401, 'token_expired', 'token_expired'],
    [503, 'suppression_unavailable', 'suppression_unavailable'],
    [404, 'line_not_found', 'line_not_found'],
    [422, 'line_unavailable', 'line_unavailable'],
    [403, 'call_owned_elsewhere', 'call_owned_elsewhere'],
    [403, 'dialer_not_enabled', 'dialer_not_enabled'],
    [404, 'call_not_found', 'call_not_found'],
  ] as const)('backend %i %s → %s', (status, code, want) => {
    expect(errorForApi({ status, code }, 'call')).toBe(want)
  })

  test('a 404 not_found is dialer_not_enabled here on every source: telling a call route apart is the caller\'s job (@ibubbl/dialer http.ts)', () => {
    expect(errorForApi({ status: 404, code: 'not_found' }, 'call')).toBe('dialer_not_enabled')
    expect(errorForApi({ status: 404, code: 'not_found' }, 'token')).toBe('dialer_not_enabled')
    expect(errorForApi({ status: 404, code: null }, 'call')).toBe('dialer_not_enabled')
  })

  test('an unknown backend code still falls back by status', () => {
    expect(errorForApi({ status: 422, code: 'something_new' }, 'call')).toBe('request_refused')
    expect(errorForApi({ status: 503, code: 'something_new' }, 'token')).toBe('token_unavailable')
  })

  test('isDialerErrorCode', () => {
    expect(isDialerErrorCode('invalid_state')).toBe(true)
    expect(isDialerErrorCode('toString')).toBe(false)
    expect(isDialerErrorCode(42)).toBe(false)
  })

  test.each([
    ['NotAllowedError', 'denied'], ['SecurityError', 'denied'],
    ['NotFoundError', 'not_found'], ['OverconstrainedError', 'not_found'],
    ['NotReadableError', 'in_use'], ['AbortError', 'in_use'],
    ['TypeError', 'unknown'], [null, 'unknown'],
  ] as const)('microphoneDetail(%s) = %s', (name, want) => {
    expect(microphoneDetail(name)).toBe(want)
  })
})
