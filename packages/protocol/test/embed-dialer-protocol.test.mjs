// Ported from the dashboard's tests/embed-dialer-protocol.test.mjs (origin/main 91bab12):
// The voice SDK's numeric codes left this package (user decision before 0.1.0): the provider-code
// tests moved to @ibubbl/dialer's transport/voice-engine/engine.test.ts, and the errors
// here are the adapter's iBubbl-level facts (BUSY, NO_ANSWER, UNCLEAR, FAILED, MIC below).
// node:test → vitest's runner; node:assert kept; imports point at the package.
// The embeddable dialer's message protocol 2 (lib/embed-dialer-protocol.ts):
// error codes and their mapping, message builders, the CRM's dial request.
// node:test runner, Node strip-types for the .ts imports.

import { test } from 'vitest'
import { EventEmitter } from 'node:events'
import assert from 'node:assert'
import {
  afterCallError,
  allowanceMessage,
  allowanceSummary,
  readAllowance,
  closeReason,
  connectionMessage,
  createCallTracker,
  createErrorThrottle,
  deviceConnectionState,
  DIALER_ERRORS,
  errorForApi,
  errorInfo,
  errorMessage,
  helloMessage,
  microphoneMessage,
  newCallRef,
  PROTOCOL_VERSION,
  readDialRequest,
  warningName,
  normalizeDialInput,
} from '../src/index.ts'

const T0 = Date.UTC(2026, 10, 25, 21, 0, 0)
const AT = '2026-11-25T21:00:00.000Z'
const CRM = 'http://127.0.0.1:8080'

// ---------------------------------------------------------------------------
// Error codes

test('the error-code set is fixed: the 17 protocol-2 codes plus the SDK codes, each with a boolean retryable', () => {
  assert.deepStrictEqual(Object.keys(DIALER_ERRORS).sort(), [
    'account_inactive', 'attempt_expired', 'audio_blocked', 'call_failed', 'call_limit_reached', 'call_not_found', 'call_owned_elsewhere',
    'connection_failed', 'dialer_not_enabled', 'idempotency_conflict', 'idempotency_key_used', 'invalid_number',
    'invalid_state', 'line_not_allowed', 'line_not_found', 'line_unavailable', 'line_unusable', 'link_expired',
    'link_invalid', 'link_used', 'microphone_unavailable', 'number_not_allowed', 'number_suppressed',
    'origin_not_allowed', 'rate_limited', 'request_refused', 'session_ended', 'session_mismatch', 'suppression_unavailable',
    'token_call_limit', 'token_expired', 'token_unavailable', 'unknown_error',
  ])
  const retryable = Object.entries(DIALER_ERRORS).filter(([, v]) => v.retryable).map(([k]) => k).sort()
  assert.deepStrictEqual(retryable, ['attempt_expired', 'call_failed', 'call_limit_reached', 'connection_failed', 'rate_limited', 'suppression_unavailable', 'token_call_limit', 'token_expired', 'token_unavailable'])
  assert.deepStrictEqual(errorInfo('rate_limited'), { code: 'rate_limited', retryable: true })
  assert.deepStrictEqual(errorInfo('link_used'), { code: 'link_used', retryable: false })
  // busy / no_answer are close reasons, never error codes.
  assert.ok(!('busy' in DIALER_ERRORS) && !('no_answer' in DIALER_ERRORS))
})

test('the 17 protocol-2 codes keep their retryable exactly (dashboard P4 re-export)', () => {
  const v2 = {
    link_invalid: false, link_used: false, link_expired: false, origin_not_allowed: false, session_ended: false,
    dialer_not_enabled: false, account_inactive: false, rate_limited: true, token_unavailable: true,
    microphone_unavailable: false, connection_failed: true, call_failed: true, invalid_number: false,
    number_not_allowed: false, line_unavailable: false, request_refused: false, call_limit_reached: true,
  }
  for (const [code, retryable] of Object.entries(v2)) assert.strictEqual(DIALER_ERRORS[code].retryable, retryable, code)
})

test('every backend refusal of /embed/dialer/* maps to a stable code', () => {
  // (status, detail.error, source) -> code. Every code the backend raises on
  // these routes (routers/dialer_embed.py, services/dialer_session_service.py).
  const rows = [
    [409, 'launch_used', 'launch', 'link_used'],
    [401, 'launch_expired', 'launch', 'link_expired'],
    [403, 'origin_not_allowed', 'launch', 'origin_not_allowed'],
    [401, 'invalid_credential', 'launch', 'link_invalid'],
    [401, 'invalid_credential', 'token', 'session_ended'],
    [401, 'invalid_credential', 'dial', 'session_ended'],
    [401, 'session_ended', 'token', 'session_ended'],
    [401, 'session_ended', 'launch', 'session_ended'],
    [404, 'not_found', 'launch', 'dialer_not_enabled'],
    [404, 'not_found', 'token', 'dialer_not_enabled'],
    [403, 'account_inactive', 'token', 'account_inactive'],
    [429, 'rate_limited', 'token', 'rate_limited'],
    [429, 'rate_limited', 'launch', 'rate_limited'],
    [422, 'invalid_phone', 'dial', 'invalid_number'],
    [422, 'call_number_unreadable', 'dial', 'invalid_number'],
    [422, 'international_calling_disabled', 'dial', 'number_not_allowed'],
    [422, 'premium_calling_disabled', 'dial', 'number_not_allowed'],
    [503, 'no_active_line', 'dial', 'line_unavailable'],
    [409, 'no_owner_rep', 'dial', 'line_unavailable'],
    [500, 'calling_unavailable', 'token', 'token_unavailable'],
  ]
  for (const [status, code, source, want] of rows) {
    assert.strictEqual(errorForApi({ status, code }, source), want, `${status} ${code} @${source}`)
  }
})

test('unmapped failures: transport/5xx are the source’s retryable code, other 4xx are request_refused', () => {
  const net = { status: 0, code: 'network_error' }
  assert.strictEqual(errorForApi(net, 'token'), 'token_unavailable')
  assert.strictEqual(errorForApi(net, 'launch'), 'connection_failed')
  assert.strictEqual(errorForApi(net, 'device'), 'connection_failed')
  assert.strictEqual(errorForApi(net, 'dial'), 'call_failed')
  assert.strictEqual(errorForApi({ status: 502, code: null }, 'token'), 'token_unavailable')
  assert.strictEqual(errorForApi({ status: 500, code: null }, 'launch'), 'connection_failed')
  assert.strictEqual(errorForApi({ status: 429, code: null }, 'dial'), 'rate_limited')
  assert.strictEqual(errorForApi({ status: 401, code: null }, 'token'), 'session_ended')
  assert.strictEqual(errorForApi({ status: 401, code: null }, 'launch'), 'link_invalid')
  assert.strictEqual(errorForApi({ status: 404, code: null }, 'token'), 'dialer_not_enabled')
  // FastAPI's own 422 (a list-shaped detail: no code) and anything else.
  assert.strictEqual(errorForApi({ status: 422, code: null }, 'dial'), 'request_refused')
  assert.strictEqual(errorForApi({ status: 403, code: 'forbidden' }, 'token'), 'request_refused')
  assert.strictEqual(errorForApi({ status: 400, code: undefined }, 'launch'), 'request_refused')
})

test('microphone messages by DOMException name', () => {
  assert.match(microphoneMessage('NotAllowedError'), /refused/)
  assert.match(microphoneMessage('NotFoundError'), /No microphone/)
  assert.match(microphoneMessage('NotReadableError'), /in use/)
  assert.match(microphoneMessage(undefined), /could not be opened/)
})

// ---------------------------------------------------------------------------
// Messages

test('hello and connection', () => {
  assert.strictEqual(PROTOCOL_VERSION, 2)
  assert.deepStrictEqual(helloMessage(T0), { type: 'ibubbl:hello', protocol: 2, at: AT })
  assert.deepStrictEqual(connectionMessage('registered', 'online', T0),
    { type: 'ibubbl:connection', protocol: 2, device: 'registered', network: 'online', at: AT })
  for (const s of ['unregistered', 'registering', 'registered', 'destroyed']) assert.strictEqual(deviceConnectionState(s), s)
  for (const s of ['busy', '', null, undefined, 3]) assert.strictEqual(deviceConnectionState(s), 'unregistered')
})

test('ibubbl:error: retryable from the table, optional fields only when known', () => {
  assert.deepStrictEqual(errorMessage('token_unavailable', 'token', 'x', T0), {
    type: 'ibubbl:error', protocol: 2, code: 'token_unavailable', retryable: true, source: 'token', message: 'x', at: AT,
  })
  assert.deepStrictEqual(
    errorMessage('call_failed', 'call', 'y', T0, { status: 0, retryInMs: 14_600, callRef: 'c_00', callId: null }),
    { type: 'ibubbl:error', protocol: 2, code: 'call_failed', retryable: true, source: 'call', message: 'y', at: AT,
      retry_in_s: 15, call_ref: 'c_00', call_id: null },
  )
  const withStatus = errorMessage('session_ended', 'token', 'z', T0, { status: 401, callRef: null })
  assert.strictEqual(withStatus.status, 401)
  assert.strictEqual(withStatus.retryable, false)
  assert.ok(!('call_ref' in withStatus) && !('call_id' in withStatus) && !('twilio_code' in withStatus)) // the field is gone from the protocol
  // No undefined-valued keys at all.
  for (const m of [withStatus, errorMessage('link_used', 'launch', 'm', T0, {})]) {
    for (const [k, v] of Object.entries(m)) assert.notStrictEqual(v, undefined, k)
  }
  assert.strictEqual(errorMessage('call_failed', 'call', 'a'.repeat(999), T0).message.length, 300)
})

test('warning names: kebab-case words only', () => {
  for (const ok of ['high-jitter', 'low-mos', 'ice-connectivity-lost', 'constant-audio-input-level', 'high-packets-lost-fraction']) {
    assert.strictEqual(warningName(ok), ok)
  }
  for (const bad of ['', 'High-Jitter', 'a b', '<script>', 'x'.repeat(65), null, 7, {}]) assert.strictEqual(warningName(bad), null)
})

test('ibubbl:dial: only from the launch origin; unreadable numbers are told apart', () => {
  const ev = (data, origin = CRM) => ({ origin, data })
  assert.deepStrictEqual(readDialRequest(ev({ type: 'ibubbl:dial', to: '(646) 555-0182' }), CRM, normalizeDialInput), { to: '+16465550182' })
  for (const to of ['abc', '', '123', 42, null, undefined]) {
    assert.deepStrictEqual(readDialRequest(ev({ type: 'ibubbl:dial', to }), CRM, normalizeDialInput), { invalid: true }, String(to))
  }
  assert.strictEqual(readDialRequest(ev({ type: 'ibubbl:dial', to: 'abc' }, 'https://evil.example'), CRM, normalizeDialInput), null)
  assert.strictEqual(readDialRequest(ev({ type: 'ibubbl:dial', to: 'abc' }), null, normalizeDialInput), null)
  assert.strictEqual(readDialRequest(ev({ type: 'ibubbl:ready' }), CRM, normalizeDialInput), null)
  assert.strictEqual(readDialRequest(ev('ibubbl:dial'), CRM, normalizeDialInput), null)
  assert.strictEqual(readDialRequest(ev(null), CRM, normalizeDialInput), null)
})

test('call_ref: c_ + 16 hex, different every time', () => {
  const refs = new Set(Array.from({ length: 200 }, () => newCallRef()))
  assert.strictEqual(refs.size, 200)
  for (const r of refs) assert.match(r, /^c_[0-9a-f]{16}$/)
})

// ---------------------------------------------------------------------------
// Error throttle

test('error throttle: one per (code, source, call_ref) per 10 s; token attempts always pass', () => {
  const t = createErrorThrottle()
  const dev = errorMessage('connection_failed', 'device', 'x', T0)
  assert.strictEqual(t.allow(dev, T0), true)
  assert.strictEqual(t.allow(dev, T0 + 9_999), false)
  assert.strictEqual(t.allow(dev, T0 + 10_000), true)
  // A different code, source or call is its own key.
  assert.strictEqual(t.allow(errorMessage('call_failed', 'device', 'x', T0), T0 + 10_001), true)
  assert.strictEqual(t.allow(errorMessage('connection_failed', 'launch', 'x', T0), T0 + 10_001), true)
  const c1 = errorMessage('call_failed', 'call', 'x', T0, { callRef: 'c_1' })
  const c2 = errorMessage('call_failed', 'call', 'x', T0, { callRef: 'c_2' })
  assert.strictEqual(t.allow(c1, T0), true)
  assert.strictEqual(t.allow(c2, T0), true)
  assert.strictEqual(t.allow(c1, T0 + 1), false)
  // Token attempts are never dropped.
  const tok = errorMessage('token_unavailable', 'token', 'x', T0)
  for (let i = 0; i < 5; i++) assert.strictEqual(t.allow(tok, T0 + i), true)
  // Old keys are pruned once there are many, without dropping live ones.
  for (let i = 0; i < 150; i++) t.allow(errorMessage('call_failed', 'call', 'x', T0, { callRef: `c_old${i}` }), T0)
  assert.strictEqual(t.allow(errorMessage('call_failed', 'call', 'x', T0, { callRef: 'c_new' }), T0 + 20_000), true)
  assert.strictEqual(t.allow(errorMessage('call_failed', 'call', 'x', T0, { callRef: 'c_new' }), T0 + 20_001), false)
})

// ---------------------------------------------------------------------------
// Why a call closed

// The voice adapter's classified errors (it maps its own vendor codes to these).
const BUSY = { cause: 'busy', code: 'call_failed' }
const NO_ANSWER = { cause: 'no_answer', code: 'call_failed' }
const UNCLEAR = { cause: 'hangup_unclear', code: 'call_failed' }
const FAILED = { cause: 'failed', code: 'call_failed' }
const MIC = { cause: 'failed', code: 'microphone_unavailable' }

const facts = (over = {}) => ({
  direction: 'inbound', opened: false, declined: false, localHangup: false, forced: null, error: null, ...over,
})

test('closeReason: every precedence row', () => {
  const r = (over) => closeReason(facts(over))
  // 1. Decline here (inbound) wins over everything.
  assert.deepStrictEqual(r({ declined: true, error: { ...UNCLEAR, beforeEnd: true } }), { reason: 'rejected' })
  // A Decline flag on an outbound call means nothing.
  assert.deepStrictEqual(r({ direction: 'outbound', declined: true }), { reason: 'no_answer' })
  // 2. The dialer gave up on a call the voice SDK closed silently.
  assert.deepStrictEqual(r({ direction: 'outbound', forced: 'connection_failed' }),
    { reason: 'failed', error: { code: 'connection_failed', retryable: true } })
  // 3. Errors before open, outbound: busy / no answer, else failed.
  const out = (fact, beforeEnd = true, over = {}) => r({ direction: 'outbound', error: { ...fact, beforeEnd }, ...over })
  assert.deepStrictEqual(out(BUSY), { reason: 'busy' })
  assert.deepStrictEqual(out(BUSY, false), { reason: 'busy' })
  assert.deepStrictEqual(out(NO_ANSWER), { reason: 'no_answer' })
  assert.deepStrictEqual(out({ ...NO_ANSWER, code: 'call_failed' }), { reason: 'no_answer' })
  assert.deepStrictEqual(out(UNCLEAR, true), { reason: 'no_answer' }) // HANGUP order: error, then disconnect
  assert.deepStrictEqual(out({ ...UNCLEAR }, true), { reason: 'no_answer' })
  assert.deepStrictEqual(out(UNCLEAR, false), { reason: 'failed', error: { code: 'call_failed', retryable: true } }) // media order
  assert.deepStrictEqual(out(FAILED, true), { reason: 'failed', error: { code: 'call_failed', retryable: true } })
  assert.deepStrictEqual(out(MIC, false), { reason: 'failed', error: { code: 'microphone_unavailable', retryable: false } })
  assert.deepStrictEqual(out(FAILED, true), { reason: 'failed', error: { code: 'call_failed', retryable: true } })
  // ... a busy-looking error after the call opened is a failure.
  assert.deepStrictEqual(out(BUSY, true, { opened: true }), { reason: 'failed', error: { code: 'call_failed', retryable: true } })
  // ... and an inbound error before open is a failure, whatever the code.
  assert.deepStrictEqual(r({ error: { ...BUSY, beforeEnd: true } }), { reason: 'failed', error: { code: 'call_failed', retryable: true } })
  assert.deepStrictEqual(r({ error: { ...MIC, beforeEnd: false } }), { reason: 'failed', error: { code: 'microphone_unavailable', retryable: false } })
  // 4. Opened, no error.
  assert.deepStrictEqual(r({ opened: true }), { reason: 'completed' })
  assert.deepStrictEqual(r({ opened: true, localHangup: true, direction: 'outbound' }), { reason: 'completed' })
  // 5./6. Never opened.
  assert.deepStrictEqual(r({ direction: 'outbound', localHangup: true }), { reason: 'cancelled' })
  assert.deepStrictEqual(r({ direction: 'outbound' }), { reason: 'no_answer' })
  assert.deepStrictEqual(r({ localHangup: true }), { reason: 'not_answered_here' }) // inbound hang-up before media: never cancelled
  assert.deepStrictEqual(r({}), { reason: 'not_answered_here' })
  // Never sent without the backend's word (elsewhere absent).
  const sent = new Set()
  for (const direction of ['inbound', 'outbound']) for (const opened of [true, false]) for (const declined of [true, false])
    for (const localHangup of [true, false]) for (const error of [null, { ...BUSY, beforeEnd: true }, { ...UNCLEAR, beforeEnd: false }])
      sent.add(closeReason({ direction, opened, declined, localHangup, forced: null, error }).reason)
  for (const never of ['missed', 'answered_elsewhere']) assert.ok(!sent.has(never), never)
})

test('closeReason: the backend’s ring outcome closes an unanswered inbound ring (Task #457)', () => {
  const r = (over) => closeReason(facts(over))
  for (const outcome of ['answered_elsewhere', 'missed', 'cancelled']) {
    assert.deepStrictEqual(r({ elsewhere: outcome }), { reason: outcome }, outcome)
    // Everything the dialer itself saw still wins over it.
    assert.deepStrictEqual(r({ elsewhere: outcome, declined: true }), { reason: 'rejected' })
    assert.deepStrictEqual(r({ elsewhere: outcome, forced: 'connection_failed' }),
      { reason: 'failed', error: { code: 'connection_failed', retryable: true } })
    assert.deepStrictEqual(r({ elsewhere: outcome, error: { ...UNCLEAR, beforeEnd: true } }),
      { reason: 'failed', error: { code: 'call_failed', retryable: true } })
    assert.deepStrictEqual(r({ elsewhere: outcome, opened: true }), { reason: 'completed' })
    assert.deepStrictEqual(r({ elsewhere: outcome, direction: 'outbound' }), { reason: 'no_answer' })
  }
  // No word from the backend: today's reason.
  assert.deepStrictEqual(r({ elsewhere: null }), { reason: 'not_answered_here' })
  assert.deepStrictEqual(r({ elsewhere: undefined }), { reason: 'not_answered_here' })
})

// (isCallOutcomeCode moved to @ibubbl/dialer's transport/voice-engine/engine-errors.ts with its test.)

// ---------------------------------------------------------------------------
// The call tracker, driven by a fake voice call (an EventEmitter); its 'error' events carry
// the adapter's classified facts (classifyError below passes them through)

class FakeCall extends EventEmitter {}

function harness() {
  const sent = []
  let clock = T0
  let n = 0
  const tracker = createCallTracker({
    post: (m) => sent.push(m),
    now: () => clock,
    newRef: () => `c_${String(++n).padStart(16, '0')}`,
    classifyError: (err) => err,
  })
  return { sent, tracker, tick: (ms) => { clock += ms }, flush: () => new Promise((resolve) => setImmediate(resolve)) }
}

const pick = (m) => {
  const { type, seq, state, previous, reason, duration_s, early_media, name, muted, error } = m
  return Object.fromEntries(Object.entries({ type: type.replace('ibubbl:', ''), seq, state, previous, reason, duration_s, early_media, name, muted, error })
    .filter(([, v]) => v !== undefined))
}

test('tracker T1: inbound answered, Wi-Fi blip, mute, rep hangs up', async () => {
  const h = harness()
  const call = new FakeCall()
  const ref = h.tracker.begin(call, { direction: 'inbound', number: '+16465550182', callId: '1926b3e3-4c1a-4d8e-9b55-0a7e2c6f1d42' })
  assert.strictEqual(h.tracker.begin(call, { direction: 'inbound', number: 'x', callId: null }), ref, 'second begin: same ref, nothing posted')
  call.emit('ringing', true) // inbound: the voice SDK never sends it; ignored anyway
  h.tick(4_000)
  call.emit('accept', call)
  call.emit('accept', call) // a duplicate changes nothing
  h.tick(10_000)
  call.emit('warning', 'ice-connectivity-lost', { threshold: 1 })
  call.emit('reconnecting', new Error('media'))
  call.emit('reconnecting', new Error('again'))
  call.emit('reconnected')
  call.emit('warning-cleared', 'ice-connectivity-lost')
  call.emit('mute', true, call)
  call.emit('mute', false, call)
  h.tick(32_400)
  h.tracker.markHangup(call)
  h.tracker.end(call)
  h.tracker.end(call) // twice: still one closed
  assert.strictEqual(h.sent.filter((m) => m.state === 'closed').length, 0, 'closed waits for the microtask')
  await h.flush()
  call.emit('warning', 'high-jitter') // after closed: dropped
  call.emit('mute', true)
  call.emit('reconnecting')
  h.tracker.end(call)
  await h.flush()
  assert.deepStrictEqual(h.sent.map(pick), [
    { type: 'call-state', seq: 1, state: 'ringing', previous: null, early_media: false },
    { type: 'call-state', seq: 2, state: 'open', previous: 'ringing' },
    { type: 'call-warning', seq: 3, name: 'ice-connectivity-lost' },
    { type: 'call-state', seq: 4, state: 'reconnecting', previous: 'open' },
    { type: 'call-state', seq: 5, state: 'open', previous: 'reconnecting' },
    { type: 'call-warning-cleared', seq: 6, name: 'ice-connectivity-lost' },
    { type: 'call-mute', seq: 7, muted: true },
    { type: 'call-mute', seq: 8, muted: false },
    { type: 'call-state', seq: 9, state: 'closed', previous: 'open', reason: 'completed', duration_s: 42 },
  ])
  for (const m of h.sent) {
    assert.strictEqual(m.protocol, 2)
    assert.strictEqual(m.call_ref, ref)
    assert.strictEqual(m.call_id, '1926b3e3-4c1a-4d8e-9b55-0a7e2c6f1d42')
    assert.match(m.at, /^2026-11-25T21:\d\d:\d\d\.\d{3}Z$/)
    assert.ok(!JSON.stringify(m).includes('CA'), 'nothing provider-call-id shaped')
  }
  assert.deepStrictEqual(h.sent[0], {
    type: 'ibubbl:call-state', protocol: 2, call_ref: ref, call_id: '1926b3e3-4c1a-4d8e-9b55-0a7e2c6f1d42', seq: 1,
    at: '2026-11-25T21:00:00.000Z', direction: 'inbound', number: '+16465550182', state: 'ringing', previous: null, early_media: false,
  })
  assert.strictEqual(h.tracker.ids(call), null, 'forgotten once closed')
})

test('tracker T2: mic denied on Answer — disconnect BEFORE error still closes as failed', async () => {
  const h = harness()
  const call = new FakeCall()
  h.tracker.begin(call, { direction: 'inbound', number: '+16465550182', callId: null })
  // The voice SDK: _disconnect() emits 'disconnect' (the hook's onEnd -> end), then 'error' in the same task.
  h.tracker.end(call)
  call.emit('error', MIC)
  await h.flush()
  assert.deepStrictEqual(h.sent.map(pick).at(-1), {
    type: 'call-state', seq: 2, state: 'closed', previous: 'ringing', reason: 'failed', duration_s: null,
    error: { code: 'microphone_unavailable', retryable: false },
  })
})

test('tracker T3: outbound busy — error BEFORE disconnect closes as busy; connecting -> ringing', async () => {
  const h = harness()
  const call = new FakeCall()
  h.tracker.begin(call, { direction: 'outbound', number: '+12125550100', callId: null })
  call.emit('ringing', true)
  call.emit('ringing', false) // only the first counts
  call.emit('error', BUSY)
  h.tracker.end(call)
  await h.flush()
  assert.deepStrictEqual(h.sent.map(pick), [
    { type: 'call-state', seq: 1, state: 'connecting', previous: null },
    { type: 'call-state', seq: 2, state: 'ringing', previous: 'connecting', early_media: true },
    { type: 'call-state', seq: 3, state: 'closed', previous: 'ringing', reason: 'busy', duration_s: null },
  ])
  assert.strictEqual(h.sent[0].call_id, null)
  assert.ok(!('early_media' in h.sent[0]), 'connecting carries no early_media')
})

test('tracker: outbound rep hang-up before answer = cancelled; never answered = no_answer; connecting -> open directly', async () => {
  const h = harness()
  const a = new FakeCall()
  h.tracker.begin(a, { direction: 'outbound', number: '+1', callId: null })
  h.tracker.markHangup(a)
  h.tracker.end(a)
  const b = new FakeCall()
  h.tracker.begin(b, { direction: 'outbound', number: '+1', callId: null })
  h.tracker.end(b)
  const c = new FakeCall()
  h.tracker.begin(c, { direction: 'outbound', number: '+1', callId: null })
  c.emit('accept')
  h.tracker.end(c)
  await h.flush()
  const closed = h.sent.filter((m) => m.state === 'closed')
  assert.deepStrictEqual(closed.map((m) => m.reason), ['cancelled', 'no_answer', 'completed'])
  assert.deepStrictEqual(h.sent.filter((m) => m.call_ref === h.sent.at(-1).call_ref).map((m) => m.state), ['connecting', 'open', 'closed'])
})

test('tracker T4: inbound ring answered elsewhere / session ended / declined / destroy-reject', async () => {
  const h = harness()
  const elsewhere = new FakeCall()
  h.tracker.begin(elsewhere, { direction: 'inbound', number: '+1', callId: 'id-1' })
  h.tracker.end(elsewhere) // bare cancel
  const declined = new FakeCall()
  h.tracker.begin(declined, { direction: 'inbound', number: '+1', callId: 'id-2' })
  h.tracker.markDeclined(declined)
  h.tracker.end(declined)
  const destroyed = new FakeCall()
  h.tracker.begin(destroyed, { direction: 'inbound', number: '+1', callId: 'id-3' })
  destroyed.emit('reject') // Device.destroy() -> call.reject(): the tracker ignores event names
  h.tracker.end(destroyed)
  await h.flush()
  assert.deepStrictEqual(h.sent.filter((m) => m.state === 'closed').map((m) => [m.call_id, m.reason, m.duration_s]), [
    ['id-1', 'not_answered_here', null],
    ['id-2', 'rejected', null],
    ['id-3', 'not_answered_here', null],
  ])
})

test('tracker: end() takes the ring outcome once; the call stays pending until then (Task #457)', async () => {
  const h = harness()
  const a = new FakeCall()
  const b = new FakeCall()
  h.tracker.begin(a, { direction: 'inbound', number: '+16465550182', callId: 'id-a' })
  h.tracker.begin(b, { direction: 'inbound', number: '+12125550100', callId: 'id-b' })
  // While the dialer waits for the backend, the ring is still pending (the session-end sweep closes it).
  assert.deepStrictEqual(h.tracker.pending(), [a, b])
  h.tracker.end(a, undefined, 'answered_elsewhere')
  h.tracker.end(a, undefined, 'missed') // a second end changes nothing
  h.tracker.end(b) // the sweep got there first ...
  h.tracker.end(b, undefined, 'missed') // ... so the late answer is dropped
  await h.flush()
  const closed = h.sent.filter((m) => m.state === 'closed')
  assert.deepStrictEqual(closed.map((m) => [m.call_id, m.reason, m.previous, m.duration_s]), [
    ['id-a', 'answered_elsewhere', 'ringing', null],
    ['id-b', 'not_answered_here', 'ringing', null],
  ])
  assert.deepStrictEqual(h.tracker.pending(), [])
})

test('tracker: two rings at once keep their own refs and seq; forced close; pending() for the sweep', async () => {
  const h = harness()
  const a = new FakeCall()
  const b = new FakeCall()
  const ra = h.tracker.begin(a, { direction: 'inbound', number: '+1', callId: null })
  const rb = h.tracker.begin(b, { direction: 'inbound', number: '+2', callId: null })
  assert.notStrictEqual(ra, rb)
  assert.deepStrictEqual(h.tracker.pending(), [a, b])
  a.emit('accept')
  h.tracker.end(b, 'connection_failed')
  assert.deepStrictEqual(h.tracker.pending(), [a], 'ending calls leave pending() at once')
  await h.flush()
  const seqs = (ref) => h.sent.filter((m) => m.call_ref === ref).map((m) => m.seq)
  assert.deepStrictEqual(seqs(ra), [1, 2])
  assert.deepStrictEqual(seqs(rb), [1, 2])
  assert.deepStrictEqual(pick(h.sent.at(-1)), {
    type: 'call-state', seq: 2, state: 'closed', previous: 'ringing', reason: 'failed', duration_s: null,
    error: { code: 'connection_failed', retryable: true },
  })
  assert.strictEqual(h.tracker.hasOpened(a), true)
  assert.strictEqual(h.tracker.hasOpened(b), false)
  assert.deepStrictEqual(h.tracker.ids(a), { callRef: ra, callId: null })
})

test('tracker: reconnecting before answer returns to the state it left; bad warning names dropped', async () => {
  const h = harness()
  const call = new FakeCall()
  h.tracker.begin(call, { direction: 'outbound', number: '+1', callId: null })
  call.emit('ringing', false)
  call.emit('reconnecting')
  call.emit('reconnected')
  call.emit('reconnected') // not reconnecting any more: ignored
  call.emit('warning', '<b>bad</b>')
  call.emit('warning', 'high-rtt')
  call.emit('error', UNCLEAR) // a non-fatal error is only recorded
  call.emit('error', BUSY) // the first error is kept
  h.tracker.end(call)
  await h.flush()
  assert.deepStrictEqual(h.sent.map(pick), [
    { type: 'call-state', seq: 1, state: 'connecting', previous: null },
    { type: 'call-state', seq: 2, state: 'ringing', previous: 'connecting', early_media: false },
    { type: 'call-state', seq: 3, state: 'reconnecting', previous: 'ringing' },
    { type: 'call-state', seq: 4, state: 'ringing', previous: 'reconnecting' },
    { type: 'call-warning', seq: 5, name: 'high-rtt' },
    { type: 'call-state', seq: 6, state: 'closed', previous: 'ringing', reason: 'no_answer', duration_s: null },
  ])
})

test('tracker: end() for a call never begun does nothing; closed comes after what the end path posted synchronously', async () => {
  const sent = []
  const tracker = createCallTracker({ post: (m) => sent.push(m.type), now: () => T0, classifyError: (err) => err })
  tracker.end(new FakeCall())
  const call = new FakeCall()
  tracker.begin(call, { direction: 'inbound', number: '+1', callId: null })
  // The hook's onEnd: old message first, then tracker.end, then more synchronous work.
  sent.push('ibubbl:call-ended')
  tracker.end(call)
  sent.push('ibubbl:session-expired')
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepStrictEqual(sent, ['ibubbl:call-state', 'ibubbl:call-ended', 'ibubbl:session-expired', 'ibubbl:call-state'])
})

test('tracker: an error the dialer ends LATER (forced disconnect) is not HANGUP-shaped -> failed, not no_answer', async () => {
  const h = harness()
  const call = new FakeCall()
  h.tracker.begin(call, { direction: 'outbound', number: '+1', callId: null })
  call.emit('error', UNCLEAR) // peerconnection answer error: no disconnect
  await h.flush() // the hook's microtask decides to disconnect
  h.tracker.end(call)
  await h.flush()
  assert.deepStrictEqual(pick(h.sent.at(-1)), {
    type: 'call-state', seq: 2, state: 'closed', previous: 'connecting', reason: 'failed', duration_s: null,
    error: { code: 'call_failed', retryable: true },
  })
  // Same fact, same task (the hang-up order: error, then end): no_answer.
  const hang = new FakeCall()
  h.tracker.begin(hang, { direction: 'outbound', number: '+1', callId: null })
  hang.emit('error', UNCLEAR)
  h.tracker.end(hang)
  await h.flush()
  assert.strictEqual(h.sent.at(-1).reason, 'no_answer')
})

test('afterCallError: ended -> none; closed -> end; answered -> goes on; unanswered and stuck -> give up', () => {
  assert.strictEqual(afterCallError({ ended: true, status: 'closed', opened: false }), 'none')
  assert.strictEqual(afterCallError({ ended: true, status: 'connecting', opened: false }), 'none')
  assert.strictEqual(afterCallError({ ended: false, status: 'closed', opened: true }), 'end')
  assert.strictEqual(afterCallError({ ended: false, status: 'closed', opened: false }), 'end')
  for (const status of ['open', 'reconnecting', null]) assert.strictEqual(afterCallError({ ended: false, status, opened: true }), 'none', String(status))
  for (const status of ['connecting', 'ringing', 'pending', 'reconnecting', null]) {
    assert.strictEqual(afterCallError({ ended: false, status, opened: false }), 'give-up', String(status))
  }
})


// ---------------------------------------------------------------------------
// Outbound calling limits: call_limit_reached and ibubbl:allowance

test('call_limit_reached maps to its own retryable code, not rate_limited', () => {
  assert.strictEqual(errorForApi({ status: 429, code: 'call_limit_reached' }, 'dial'), 'call_limit_reached')
  assert.deepStrictEqual(errorInfo('call_limit_reached'), { code: 'call_limit_reached', retryable: true })
  // A plain 429 (the per-session request budget) is still rate_limited.
  assert.strictEqual(errorForApi({ status: 429, code: 'rate_limited' }, 'dial'), 'rate_limited')
  assert.strictEqual(errorForApi({ status: 429, code: null }, 'dial'), 'rate_limited')
  const m = errorMessage('call_limit_reached', 'dial', 'This line has placed too many calls in the last minute.', T0, { status: 429, retryInMs: 12_400 })
  assert.deepStrictEqual(m, {
    type: 'ibubbl:error', protocol: 2, code: 'call_limit_reached', retryable: true, source: 'dial',
    message: 'This line has placed too many calls in the last minute.', at: AT, status: 429, retry_in_s: 12,
  })
})

const counter = (used, limit) => ({ used, limit })
const line = (state, over = {}) => ({
  line_number: '+19175550199', state,
  calls_last_minute: counter(0, 4), calls_last_hour: counter(0, 40), calls_today: counter(0, 200),
  numbers_today: counter(0, 100), at_once: counter(0, null), ...over,
})
const allowance = (over = {}) => ({
  mode: 'enforce',
  resets_at: '2026-11-26T05:00:00.000000Z',
  session: { calls_last_10_min: counter(0, 10), at_once: counter(0, 1) },
  customer: { calls_today: counter(3, 300), numbers_today: counter(2, 150), at_once: counter(0, 2), minutes_today: counter(4, null) },
  lines: [line('ok')],
  ...over,
})

test('readAllowance takes the backend shape and refuses anything else', () => {
  const a = allowance()
  assert.strictEqual(readAllowance(a), a)
  assert.ok(readAllowance(allowance({ session: null, lines: [] })))
  for (const bad of [
    null, undefined, 'x', {}, allowance({ mode: 'off' }), allowance({ resets_at: 5 }),
    allowance({ customer: { ...allowance().customer, at_once: { used: '1', limit: 2 } } }),
    allowance({ session: { calls_last_10_min: counter(0, 10) } }),
    allowance({ lines: 'none' }), allowance({ lines: [line('maybe')] }),
    allowance({ lines: [line('ok', { calls_today: { used: 1 } })] }),
  ]) {
    assert.strictEqual(readAllowance(bad), null, JSON.stringify(bad))
  }
})

test('readAllowance reads a line with line_id and one without it (older backend)', () => {
  const withId = allowance({ lines: [line('ok', { line_id: 'line_1' })] })
  assert.strictEqual(readAllowance(withId), withId)
  assert.strictEqual(readAllowance(withId).lines[0].line_id, 'line_1')
  const nullId = allowance({ lines: [line('ok', { line_id: null })] })
  assert.strictEqual(readAllowance(nullId), nullId)
  const noId = allowance({ lines: [line('soft')] })
  assert.ok(!('line_id' in noId.lines[0]))
  assert.strictEqual(readAllowance(noId), noId)
  assert.strictEqual(readAllowance(noId).lines[0].line_id ?? null, null)
})

test('ibubbl:allowance carries the allowance as given', () => {
  const a = allowance()
  assert.deepStrictEqual(allowanceMessage(a, T0), { type: 'ibubbl:allowance', protocol: 2, allowance: a, at: AT })
})

test('allowanceSummary: one line in enforce, nothing in shadow or when all is ok', () => {
  assert.strictEqual(allowanceSummary(null), null)
  assert.strictEqual(allowanceSummary(allowance()), null)
  assert.deepStrictEqual(allowanceSummary(allowance({ lines: [line('soft'), line('ok')] })),
    { level: 'warning', text: 'Approaching the call limit on a line.' })
  assert.deepStrictEqual(allowanceSummary(allowance({ lines: [line('hard'), line('hard')] })),
    { level: 'stop', text: 'Call limit reached on your lines. Try again shortly.' })
  assert.strictEqual(allowanceSummary(allowance({ lines: [line('hard'), line('ok')] })).level, 'warning')
  assert.deepStrictEqual(
    allowanceSummary(allowance({ customer: { ...allowance().customer, calls_today: counter(300, 300) } })),
    { level: 'stop', text: 'Daily call limit reached for this account. Calls resume tomorrow.' })
  assert.deepStrictEqual(
    allowanceSummary(allowance({ session: { calls_last_10_min: counter(10, 10), at_once: counter(0, 1) } })),
    { level: 'stop', text: 'Call limit reached for this dialer. Try again in a few minutes.' })
  // A counter whose limit is off is never "full".
  assert.strictEqual(allowanceSummary(allowance({ customer: { ...allowance().customer, minutes_today: counter(999, null) } })), null)
  // Shadow: counted, never shown as reached.
  assert.strictEqual(allowanceSummary(allowance({ mode: 'shadow', lines: [line('hard')] })), null)
})
