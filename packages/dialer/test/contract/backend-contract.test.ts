// The contract with backend PR-1 (968ad46): every response shape in
// test/fixtures/backend-pr1.json goes through the reader the SDK uses, and
// every error through the HTTP error table. The fake backend serves these
// same fixtures, so the engine tests run on the real shapes.

import { isMintTokenResponse } from '@ibubbl/dialer-protocol'
import { describe, expect, test } from 'vitest'
import { mapHttpFailure } from '../../src/backend/http.js'
import { endTarget, newCallModel } from '../../src/state/call-machine.table.js'
import { readCallDetails, readLinesFor, readLiveCalls, readOutcome, readPrepared, readVoiceToken } from '../../src/backend/wire-readers.js'
import fixture from '../fixtures/backend-pr1.json'

const NOW = Date.parse('2026-11-28T21:00:00Z')

describe('backend PR-1 response shapes', () => {
  test('POST /v1/dialer/tokens (what a tokenProvider resolves to)', () => {
    expect(isMintTokenResponse(fixture.mint)).toBe(true)
  })

  test('POST /token: the JWT lives ttl_seconds; expires_at is the SESSION\'s end and only caps it', () => {
    const v = readVoiceToken(fixture.voice_token, NOW)
    expect(v.token).toMatch(/^eyJ/)
    expect(v.expiresAt).toBe(NOW + 600_000)
    expect(readVoiceToken({ ...fixture.voice_token, expires_at: '2026-11-28T21:02:00Z' }, NOW).expiresAt).toBe(NOW + 120_000)
    expect(() => readVoiceToken({ ...fixture.voice_token, token: '' }, NOW)).toThrow(expect.objectContaining({ code: 'token_unavailable' }))
    expect(() => readVoiceToken({ token: 'x' }, NOW)).toThrow(expect.objectContaining({ code: 'token_unavailable' }))
  })

  test('POST /calls/prepare', () => {
    expect(readPrepared(fixture.prepare)).toEqual({
      attemptId: fixture.prepare.attempt_id, lineId: fixture.prepare.line_id, lineNumber: '+19175550111', to: '+13475550100', contactName: 'Dana Contact', allowance: null,
    })
    expect(() => readPrepared({ ...fixture.prepare, attempt_id: null })).toThrow(expect.objectContaining({ code: 'call_failed' }))
  })

  test('POST /lines/for: the chosen line, why, a candidate, and the three lines with allowed / usable', () => {
    const ok = readLinesFor(fixture.lines_for)
    expect(ok.line).toEqual({ id: fixture.lines_for.line.id, number: '+19175550122' })
    expect(ok.usable).toBe(true)
    expect(ok.conversationLine).toEqual({ id: fixture.lines_for.conversation_line.id, number: '+19175550122', allowed: true, usable: true })
    expect(ok.defaultLine?.number).toBe('+19175550111')
    const refused = readLinesFor(fixture.lines_for_refused)
    expect(refused).toMatchObject({ line: null, usable: false, reason: 'line_not_allowed', textingLine: null, defaultLine: null })
    expect(refused.candidate).toEqual(fixture.lines_for_refused.candidate)
    expect(refused.conversationLine).toEqual({ id: fixture.lines_for_refused.conversation_line.id, number: null, allowed: false, usable: false })
    expect(() => readLinesFor({})).toThrow(expect.objectContaining({ code: 'call_failed' }))
  })

  test('GET /calls/{id}', () => {
    expect(readCallDetails(fixture.call_details)).toEqual({ id: fixture.call_details.id, direction: 'inbound', lineId: fixture.call_details.line_id, lineNumber: '+19175550111', contactName: 'Casey Caller' })
    expect(readCallDetails({})).toBeNull()
  })

  test('GET /calls/by-attempt/{attempt_id} (#165): the same shape as /calls/{id}; it gives an outbound call its id', () => {
    expect(readCallDetails(fixture.call_by_attempt)).toEqual({
      id: fixture.call_by_attempt.id, direction: 'outbound', lineId: fixture.call_by_attempt.line_id, lineNumber: '+19175550111', contactName: 'Dana Contact',
    })
    expect(Object.keys(fixture.call_by_attempt).sort()).toEqual(Object.keys(fixture.call_details).sort())
    // A route that names one call: iBubbl's 404 not_found is call_not_found there, and dialer_not_enabled elsewhere.
    expect(mapHttpFailure(404, fixture.errors.by_attempt_not_found.body, null, 'call', NOW, 'call').code).toBe('call_not_found')
    expect(mapHttpFailure(404, fixture.errors.by_attempt_not_found.body, null, 'token', NOW).code).toBe('dialer_not_enabled')
  })

  test('POST /calls/end (#165): {call_id} for an inbound call, {attempt_id} for an outbound one; both 204', () => {
    const inbound = newCallModel({ status: 'open', callRef: 'c_1', direction: 'inbound', remoteNumber: '+1', lastPublic: 'open', callId: fixture.calls_end.by_call_id_inbound.request.call_id, opened: true })
    const outbound = newCallModel({ status: 'open', callRef: 'c_2', direction: 'outbound', remoteNumber: '+1', lastPublic: 'open', callId: fixture.call_by_attempt.id, attemptId: fixture.calls_end.by_attempt_id_outbound.request.attempt_id, opened: true })
    const wire = (t: ReturnType<typeof endTarget>) => (t && 'callId' in t ? { call_id: t.callId } : t ? { attempt_id: t.attemptId } : null)
    expect(wire(endTarget(inbound))).toEqual(fixture.calls_end.by_call_id_inbound.request)
    expect(wire(endTarget(outbound))).toEqual(fixture.calls_end.by_attempt_id_outbound.request)
    expect(fixture.calls_end.by_attempt_id_outbound.status).toBe(204)
    expect(fixture.calls_end.attempt_not_placed_yet.status).toBe(204)
    expect(Object.keys(fixture.calls_end.beacon_body).sort()).toEqual(['attempt_id', 'credential'])
  })

  test('POST /calls/end {call_id} (d519ce9, live test F1/F3): endLiveCall()\'s shape ends this session\'s own outbound call too; another tab of the same user gets 403 call_owned_elsewhere', () => {
    expect(Object.keys(fixture.calls_end.by_call_id_own_outbound.request)).toEqual(['call_id'])
    expect(fixture.calls_end.by_call_id_own_outbound.request.call_id).toBe(fixture.call_by_attempt.id)
    expect(fixture.calls_end.by_call_id_own_outbound.status).toBe(204)
    const owned = mapHttpFailure(403, fixture.errors.call_owned_elsewhere.body, null, 'call', NOW, 'call')
    expect([owned.code, owned.status, owned.message]).toEqual(['call_owned_elsewhere', 403, fixture.errors.call_owned_elsewhere.body.detail.message])
  })

  test('GET /calls/live is {calls: [...]} (not {data})', () => {
    expect(readLiveCalls(fixture.calls_live)).toEqual([
      { id: fixture.calls_live.calls[0]?.id, direction: 'inbound', lineNumber: '+19175550111', ownedHere: false },
      { id: fixture.calls_live.calls[1]?.id, direction: 'outbound', lineNumber: null, ownedHere: true },
    ])
    expect(readLiveCalls(fixture.calls_live_empty)).toEqual([])
    expect(readLiveCalls({ data: fixture.calls_live.calls })).toEqual([])
    expect(readLiveCalls({ calls: [null, { id: '' }, { id: 'x', direction: 'sideways' }] })).toEqual([{ id: 'x', direction: 'inbound', lineNumber: null, ownedHere: false }])
  })

  test('GET /calls/{id}/outcome: three final answers; ringing and answered_here mean "ask again"', () => {
    expect(fixture.outcomes.map(readOutcome)).toEqual(['answered_elsewhere', 'missed', 'cancelled', null, null])
  })

  test('every refusal maps to one stable code (and token_expired is retryable, not a session end)', () => {
    const want: Record<string, [string, 'token' | 'call']> = {
      token_expired: ['token_expired', 'token'],
      invalid_credential: ['session_ended', 'token'],
      session_ended: ['session_ended', 'call'],
      origin_not_allowed: ['origin_not_allowed', 'token'],
      dialer_not_enabled: ['dialer_not_enabled', 'token'],
      line_not_allowed: ['line_not_allowed', 'call'],
      line_unusable: ['line_unusable', 'call'],
      number_suppressed: ['number_suppressed', 'call'],
      idempotency_key_used: ['idempotency_key_used', 'call'],
      idempotency_conflict: ['idempotency_conflict', 'call'],
      session_mismatch: ['session_mismatch', 'token'],
      token_call_limit: ['token_call_limit', 'call'],
      call_limit_reached: ['call_limit_reached', 'call'],
      rate_limited: ['rate_limited', 'token'],
      call_limits_unavailable: ['call_failed', 'call'],
      suppression_unavailable: ['suppression_unavailable', 'call'],
      call_owned_elsewhere: ['call_owned_elsewhere', 'call'],
      twilio_voice_not_configured: ['token_unavailable', 'token'],
    }
    expect(Object.keys(fixture.errors).filter((k) => k !== 'by_attempt_not_found').sort()).toEqual(Object.keys(want).sort())
    for (const [name, e] of Object.entries(fixture.errors)) {
      if (name === 'by_attempt_not_found') continue
      const [code, kind] = want[name] ?? ['', 'call']
      const headers = 'headers' in e ? (e.headers as Record<string, string>) : {}
      const f = mapHttpFailure(e.status, e.body, { get: (h) => headers[h] ?? null }, kind, NOW)
      expect(f.code, name).toBe(code)
    }
    expect(mapHttpFailure(429, fixture.errors.call_limit_reached.body, null, 'call', NOW).retryAfterMs).toBe(30_000)
    // PR-2: the opt-out check failed or timed out → retryable, and NOT a generic 5xx call_failed.
    const sup = mapHttpFailure(503, fixture.errors.suppression_unavailable.body, null, 'call', NOW)
    expect([sup.code, sup.retryAfterMs, sup.message]).toEqual(['suppression_unavailable', null, "This call can't be placed right now. Try again later."])
    expect(mapHttpFailure(429, fixture.errors.rate_limited.body, { get: (h) => (h === 'Retry-After' ? '20' : null) }, 'token', NOW).retryAfterMs).toBe(20_000)
  })
})
