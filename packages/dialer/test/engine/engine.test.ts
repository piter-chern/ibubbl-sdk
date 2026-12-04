import { afterEach, describe, expect, test } from 'vitest'
import { createEngine } from '../../src/create.js'
import { RINGING_PROMPT } from '../../src/engine/engine.js'
import { createEffectExecutor } from '../../src/engine/effect-executor.js'
import type { EffectHandlers } from '../../src/engine/effect-executor.js'
import { silentLog } from '../../src/log/logger.js'
import { DisposalRegistry } from '../../src/platform/disposables.js'
import { CALL_EVENT_TYPES, CALL_TABLE, startInboundCall, startOutboundCall, transitionCall } from '../../src/state/call-machine.js'
import type { CallEvent, CallEventType } from '../../src/state/call-machine.js'
import { newCallModel } from '../../src/state/call-machine.table.js'
import { DIALER_EVENT_TYPES, DIALER_STATUSES, DIALER_TABLE, INITIAL_DIALER, transitionDialer } from '../../src/state/dialer-machine.js'
import type { DialerEvent } from '../../src/state/dialer-machine.js'
import { EFFECT_KINDS } from '../../src/state/effects.js'
import type { EffectKind } from '../../src/state/effects.js'
import { CALL_STATUSES } from '../../src/state/project.js'
import { DialerError } from '../../src/index.js'
import type { Call, TokenRefreshFailedInfo } from '../../src/index.js'
import { FakeBackend } from '../fakes/fake-backend.js'
import { createFakePlatform } from '../fakes/fake-platform.js'
import { FakeVoiceTransport } from '../fakes/fake-transport.js'
import { createHarness, startReady } from '../fakes/harness.js'
import type { Harness } from '../fakes/harness.js'

const harnesses: Harness[] = []
const make = (...args: Parameters<typeof createHarness>) => {
  const h = createHarness(...args)
  harnesses.push(h)
  return h
}
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.dialer.destroy()
})

async function ringAndGet(h: Harness, from = '+13475550100', callId: string | null = 'call_in_1'): Promise<{ call: Call; fc: ReturnType<FakeVoiceTransport['ring']> }> {
  let call: Call | null = null
  const off = h.dialer.on('incoming', (c) => {
    call = c
  })
  const fc = h.transport.ring(from, callId)
  await h.scheduler.advance(0)
  off()
  if (!call) throw new Error('no incoming')
  return { call, fc }
}

describe('page close is synchronous and in order (#473)', () => {
  test('ringing call ignored before the voice device\'s own pagehide runs; both beacons started in the same dispatch', async () => {
    const h = make()
    await startReady(h)
    // An answered outbound call whose /calls/end is still retrying, plus a ringing inbound call.
    const out = await h.dialer.call('+13475550100')
    const ofc = h.transport.lastCall()
    ofc.emit({ type: 'accepted' })
    h.fetch.route('POST /calls/end', () => ({ status: 503, body: { detail: { error: 'x' } } }))
    out.hangup()
    await h.scheduler.advance(0)
    const { fc } = await ringAndGet(h, '+13475550199', 'call_in_2')
    expect(fc.status()).toBe('pending')
    h.order.entries.length = 0
    h.beacon.sent.length = 0

    h.lifecycle.fire('pagehide')
    // No await: everything below happened inside the one dispatch.
    expect(h.beacon.sent.map((b) => new URL(b.url).pathname)).toEqual(['/embed/dialer/calls/end', '/embed/dialer/token/release'])
    expect(h.order.entries).toEqual([
      'transport.ignore',
      'beacon /calls/end',
      'beacon /token/release',
      'engine.pagehide',
      'engine.reject:closed',
      'engine.reject:closed',
    ])
    expect(fc.commands).not.toContain('reject')
    for (const b of h.beacon.sent) expect(typeof b.body['credential']).toBe('string')
    expect(h.beacon.sent[0]?.body).toMatchObject({ attempt_id: 'att_1' })
  })

  test('a ringing call closes with one reason (not_answered_here) and the prompt is disarmed', async () => {
    const h = make()
    await startReady(h)
    const { call } = await ringAndGet(h)
    expect(h.lifecycle.prompt).toBe(RINGING_PROMPT)
    const closes: string[] = []
    call.on('closed', ({ reason }) => closes.push(reason))
    h.lifecycle.fire('pagehide')
    expect(closes).toEqual(['not_answered_here'])
    expect(h.lifecycle.prompt).toBeNull()
  })
})

describe('leaks (plan §6A)', () => {
  test('create → call → end → destroy, 50 times: zero listeners, timers, tracks and channels left', async () => {
    const fp = createFakePlatform(7)
    const backend = new FakeBackend(fp.fetch, fp.scheduler)
    const transports: FakeVoiceTransport[] = []
    const registries: DisposalRegistry[] = []
    for (let i = 0; i < 50; i++) {
      const transport = new FakeVoiceTransport(fp.order, fp.media, fp.lifecycle)
      const registry = new DisposalRegistry()
      transports.push(transport)
      registries.push(registry)
      const { Dialer } = await import('../../src/index.js')
      const dialer = new Dialer({ tokenProvider: backend.provider, logger: { error() {}, warn() {}, info() {}, debug() {} }, _testing: { platform: fp.platform, transport: () => Promise.resolve(transport), registry } } as never)
      const started = dialer.start()
      // From the second dialer on, a stored session id exists: start() first asks other tabs (100 ms).
      await fp.scheduler.advance(200)
      await started
      const call = await dialer.call('+13475550100')
      transport.lastCall().emit({ type: 'accepted' })
      transport.lastCall().emit({ type: 'audioArrived' })
      if (i % 2 === 0) {
        call.hangup()
      } else {
        const ring = transport.ring('+13475550111', `call_${i}`)
        await fp.scheduler.advance(0)
        ring.emit({ type: 'cancelled' })
        await fp.scheduler.advance(0)
        transport.lastCall().emit({ type: 'disconnected', cause: 'remote' })
      }
      await fp.scheduler.advance(0)
      await dialer.destroy()
      await fp.scheduler.advance(0)
    }
    expect(fp.lifecycle.listenerCount()).toBe(0)
    expect(fp.scheduler.pending()).toBe(0)
    expect(fp.media.liveTracks()).toHaveLength(0)
    expect(fp.media.listenerCount()).toBe(0)
    expect(fp.channels.open).toBe(0)
    expect(fp.fetch.inFlight).toBe(0)
    for (const r of registries) expect(r.count()).toBe(0)
    for (const t of transports) {
      expect(t.listenerCount()).toBe(0)
      expect(t.audio.listenerCount()).toBe(0)
      for (const c of t.calls) expect(c.listenerCount()).toBe(0)
    }
  })
})

describe('teardown proof: every track the SDK obtained is stopped', () => {
  test.each(['closed', 'destroy', 'pagehide'] as const)('after %s', async (how) => {
    const h = make()
    await startReady(h)
    const call = await h.dialer.call('+13475550100')
    const fc = h.transport.lastCall()
    fc.emit({ type: 'accepted' })
    expect(h.media.liveTracks().length).toBeGreaterThan(0)
    if (how === 'closed') call.hangup()
    if (how === 'destroy') await h.dialer.destroy()
    if (how === 'pagehide') h.lifecycle.fire('pagehide')
    await h.scheduler.advance(0)
    expect(h.media.tracks.length).toBeGreaterThanOrEqual(2) // the mic probe + the call's stream
    for (const t of h.media.tracks) expect(t.readyState, t.label).toBe('ended')
  })

  test('#479: a call the transport closed silently gets its media released', async () => {
    const h = make()
    await startReady(h)
    await h.dialer.call('+13475550100')
    const fc = h.transport.lastCall()
    fc.emit({ type: 'transportClosed' })
    await h.scheduler.advance(0)
    expect(fc.commands).toContain('releaseMedia')
    expect(fc.track?.readyState).toBe('ended')
  })
})

describe('redaction: no secret or personal data reaches any log entry', () => {
  test('a token refusal carrying a phone number and a JWT: the error event keeps them for the app, no log entry does', async () => {
    const h = make({ debugLog: true })
    await startReady(h)
    const refreshFailures: TokenRefreshFailedInfo[] = []
    h.dialer.on('tokenRefreshFailed', (info) => refreshFailures.push(info))
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlc2lnbmF0dXJl'
    h.backend.tokenQueue.push({ status: 500, headers: { 'X-Request-Id': 'req_tok_3' }, body: { detail: { error: 'token_unavailable', message: 'busy for +13475550100', echo: jwt } } })
    h.transport.emit({ type: 'tokenRejected' })
    await h.scheduler.advance(0)
    // the app gets the backend's own answer (the same as a call() rejection)
    expect(refreshFailures[0]?.error).toMatchObject({ code: 'token_unavailable', message: 'busy for +13475550100', requestId: 'req_tok_3', detail: { echo: jwt } })
    // the log saw the refusal, redacted
    expect(h.logs.map((l) => l.entry.event)).toContain('backend.failure')
    const text = JSON.stringify(h.logs)
    for (const secret of ['3475550100', 'eyJ', 'c2lnbmF0dXJl']) expect(text, secret).not.toContain(secret)
  })

  test('state changes, errors, ignored events, voice-SDK log forwarding, backend and token failures', async () => {
    const h = make({ debugLog: true })
    h.backend.providerFailures.push(Object.assign(new Error('provider said: token t_tokXabcdef.s3cretS3cretS3cret for +13475550100'), { code: 'token_unavailable' }))
    const started = h.dialer.start()
    await h.scheduler.advance(6_000)
    await started
    // state changes with numbers and names
    const call = await h.dialer.call('+13475550100')
    const fc = h.transport.lastCall()
    fc.emit({ type: 'accepted' })
    // errors
    fc.emit({ type: 'error', code: 'call_failed', closed: false })
    // ignored events
    fc.emit({ type: 'accepted' })
    fc.emit({ type: 'ringing', earlyMedia: false })
    // the voice SDK's log lines (the adapter already scrubbed; the log path redacts again)
    h.transport.emit({ type: 'log', level: 'warn', line: 'ws error eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlc2lnbmF0dXJl CA0123456789abcdef0123456789abcdef to +13475550100' })
    call.hangup()
    await h.scheduler.advance(0)
    // a backend refusal carrying personal data in its message
    h.backend.prepareQueue.push({ status: 422, body: { detail: { error: 'number_suppressed', message: 'Dana Contact (+13475550100) opted out' } } })
    await expect(h.dialer.call('+13475550100')).rejects.toMatchObject({ code: 'number_suppressed' })
    // a token refusal path
    h.lifecycle.fire('offline')
    h.lifecycle.fire('online')
    await h.scheduler.advance(0)
    const text = JSON.stringify(h.logs)
    expect(h.logs.length).toBeGreaterThan(10)
    for (const secret of ['3475550100', 's3cret', 'eyJ', 'CA0123456789abcdef', 'Dana Contact', 'Casey', 't_tok']) {
      expect(text, secret).not.toContain(secret)
    }
    expect(text).toContain('•••• 0100')
    const events = new Set(h.logs.map((l) => l.entry.event))
    for (const e of ['call.state', 'call.error', 'call.ignored_event', 'transport.log', 'backend.failure', 'dialer.state']) expect(events, e).toContain(e)
  })
})

describe('ringing prompt (protectRinging)', () => {
  test('armed on incoming; disarmed on accept, on ignore, on close; two rings → disarmed only after both end', async () => {
    const h = make()
    await startReady(h)
    const a = await ringAndGet(h, '+13475550101', 'c1')
    expect(h.lifecycle.prompt).toBe(RINGING_PROMPT)
    a.call.accept()
    await h.scheduler.advance(0)
    expect(h.lifecycle.prompt).toBeNull()
    a.fc.emit({ type: 'accepted' })
    a.fc.emit({ type: 'disconnected', cause: 'remote' })
    const b = await ringAndGet(h, '+13475550102', 'c2')
    expect(h.lifecycle.prompt).toBe(RINGING_PROMPT)
    b.call.ignore()
    expect(h.lifecycle.prompt).toBeNull()
    const c = await ringAndGet(h, '+13475550103', null)
    const d = await ringAndGet(h, '+13475550104', null)
    c.fc.emit({ type: 'cancelled' })
    expect(h.lifecycle.prompt).toBe(RINGING_PROMPT)
    d.fc.emit({ type: 'cancelled' })
    expect(h.lifecycle.prompt).toBeNull()
  })

  test('never armed with protectRinging: false', async () => {
    const h = make({ protectRinging: false })
    await startReady(h)
    await ringAndGet(h)
    expect(h.lifecycle.promptChanges).toEqual([])
  })
})

describe('audio rules (lab L6)', () => {
  test('audio events on every context change; audio_blocked at ready and each incoming only while not running; accept proceeds', async () => {
    const h = make()
    h.transport.audio.resumable = false
    const audio: boolean[] = []
    const warnings: string[] = []
    h.dialer.on('audio', ({ playable }) => audio.push(playable))
    h.dialer.on('warning', (w) => warnings.push(w))
    await startReady(h)
    expect(h.dialer.audioPlayable).toBe(false)
    expect(warnings).toEqual(['audio_blocked'])
    const first = await ringAndGet(h, '+13475550101', 'c1')
    expect(warnings).toEqual(['audio_blocked', 'audio_blocked'])
    first.call.accept()
    expect(first.fc.commands).toContain('accept')
    first.fc.emit({ type: 'accepted' })
    first.fc.emit({ type: 'disconnected', cause: 'remote' })
    h.transport.audio.setState('interrupted')
    h.transport.audio.setState('running')
    expect(h.dialer.audioPlayable).toBe(true)
    await ringAndGet(h, '+13475550102', 'c2')
    expect(warnings).toEqual(['audio_blocked', 'audio_blocked'])
    h.transport.audio.setState('suspended')
    expect(audio.slice(-3)).toEqual([false, true, false])
    expect(audio[0]).toBe(false)
  })

  test('enableAudio() resumes the context inside the click and reports playable', async () => {
    const h = make()
    h.transport.audio.resumable = false
    await startReady(h)
    h.transport.audio.resumable = true
    await expect(h.dialer.enableAudio()).resolves.toBe(true)
    expect(h.silentAudio.plays).toBeGreaterThan(0)
  })
})

describe('effect coverage', () => {
  test('every effect kind is produced by some transition and handled by the executor', () => {
    const produced = new Set<EffectKind>()
    const REF = 'c_0000000000000000'
    for (const e of startOutboundCall({ callRef: REF, to: '+1', lineId: null, idempotencyKey: 'k' }).effects) produced.add(e.kind)
    for (const e of startInboundCall({ callRef: REF, from: '+1', callId: 'x' }).effects) produced.add(e.kind)
    for (const status of CALL_STATUSES) {
      for (const direction of ['inbound', 'outbound'] as const) {
        const m = newCallModel({ status, callRef: REF, direction, remoteNumber: '+1', lastPublic: 'open', callId: 'id', attemptId: 'att', opened: status === 'open' || status === 'reconnecting', endRequested: status === 'closing' })
        for (const t of CALL_EVENT_TYPES) {
          if (typeof CALL_TABLE[status][t] !== 'function') continue
          const event = sampleCall(t, REF)
          for (const e of transitionCall(m, event).effects) produced.add(e.kind)
        }
      }
    }
    for (const status of DIALER_STATUSES) {
      for (const t of DIALER_EVENT_TYPES) {
        if (typeof DIALER_TABLE[status][t] !== 'function') continue
        const m = { ...INITIAL_DIALER, status, hasCredentials: true, online: t !== 'online', reregisterPending: true }
        const event = (t === 'destroy' ? { type: t, ringing: ['c_1'] } : t === 'refreshFailed' ? { type: t, error: { code: 'token_unavailable', retryable: true }, fatal: false, retryInMs: 1, callLive: false } : t === 'startFailed' ? { type: t, error: { code: 'microphone_unavailable', retryable: false } } : { type: t }) as DialerEvent
        for (const e of transitionDialer(m, event).effects) produced.add(e.kind)
        if (t === 'refreshFailed') {
          const live: DialerEvent = { type: t, error: { code: 'session_ended', retryable: false }, fatal: true, retryInMs: null, callLive: true }
          for (const e of transitionDialer(m, live).effects) produced.add(e.kind)
        }
      }
    }
    expect([...produced].sort()).toEqual([...EFFECT_KINDS].sort())

    const fp = createFakePlatform()
    const engine = createEngine({
      tokenProvider: () => Promise.reject(new Error('unused')), apiBaseUrl: 'https://api.test', logger: undefined, logLevel: 'error', storage: 'none',
      engine: { playIncomingRingtone: true, debugLog: false, protectRinging: true, closeProtection: true },
      platform: fp.platform, transport: () => Promise.resolve(new FakeVoiceTransport(fp.order, fp.media)),
    })
    expect([...engine.handledEffectKinds()].sort()).toEqual([...EFFECT_KINDS].sort())
    void engine.destroy()
  })

  test('an unhandled effect kind fails', () => {
    const executor = createEffectExecutor({} as EffectHandlers, silentLog)
    expect(() => executor.execute({ kind: 'beacon.releaseToken' })).toThrow(/unhandled effect kind/)
  })
})

function sampleCall(t: CallEventType, callRef: string): CallEvent {
  const id = { callRef }
  const map: Partial<Record<CallEventType, CallEvent>> = {
    mute: { type: 'mute', muted: true },
    sendDigits: { type: 'sendDigits', digits: '1' },
    ringing: { type: 'ringing', earlyMedia: false, ...id },
    accepted: { type: 'accepted', at: 0, ...id },
    disconnected: { type: 'disconnected', cause: 'remote', ...id },
    error: { type: 'error', code: 'call_failed', closed: false, ...id },
    warning: { type: 'warning', name: 'w', ...id },
    warningCleared: { type: 'warningCleared', name: 'w', ...id },
    muted: { type: 'muted', muted: true, ...id },
    prepared: { type: 'prepared', attemptId: 'att', lineId: null, lineNumber: null, contactName: null, ...id },
    prepareFailed: { type: 'prepareFailed', error: { code: 'call_failed', retryable: true }, ...id },
    details: { type: 'details', detailsCallId: 'x', lineId: 'l', lineNumber: 'n', contactName: 'c', ...id },
    outcome: { type: 'outcome', outcome: 'missed', ...id },
  }
  if (map[t]) return map[t]
  if (['accept', 'ignore', 'hangup', 'pagehide', 'teardown'].includes(t)) return { type: t } as CallEvent
  return { type: t, ...id } as CallEvent
}

describe('registration, lifecycle, tokens (engine level)', () => {
  test('two unregistered → one automatic re-register, then registration_lost; reconnect() registers again', async () => {
    const h = make()
    await startReady(h)
    const warnings: string[] = []
    h.dialer.on('warning', (w) => warnings.push(w))
    h.transport.autoRegister = false
    const before = h.transport.registerCalls
    h.transport.emit({ type: 'unregistered' })
    await h.scheduler.advance(10_000)
    expect(h.transport.registerCalls).toBe(before + 1)
    h.transport.emit({ type: 'unregistered' })
    await h.scheduler.advance(60_000)
    expect(h.transport.registerCalls).toBe(before + 1)
    expect(warnings).toContain('registration_lost')
    expect(h.dialer.status).toBe('degraded')
    h.transport.autoRegister = true
    await h.dialer.reconnect()
    expect(h.dialer.status).toBe('ready')
  })

  test('voice token refreshed at ~50% of its lifetime; the credential at ~50% of its own', async () => {
    const h = make()
    await startReady(h)
    expect(h.backend.voiceTokens).toBe(1)
    await h.scheduler.advance(6 * 60_000)
    expect(h.backend.voiceTokens).toBe(2)
    expect(h.transport.tokens.length).toBeGreaterThanOrEqual(2)
    await h.scheduler.advance(4 * 60_000)
    expect(h.backend.mints).toBeGreaterThanOrEqual(2)
    expect(h.backend.lastProviderRequest).toEqual({ sessionId: 'sess_1', reason: 'refresh' })
  })

  test('a refresh failure retries 5 / 15 / 45 s (jittered), told through tokenRefreshFailed; a fatal one stops the dialer', async () => {
    const h = make()
    await startReady(h)
    const failed: (number | null)[] = []
    h.dialer.on('tokenRefreshFailed', ({ retryInMs }) => failed.push(retryInMs))
    h.backend.tokenQueue.push('network-error', 'network-error')
    h.transport.emit({ type: 'tokenRejected' })
    await h.scheduler.advance(30_000)
    expect(failed).toEqual([5_000, 15_000])
    expect(h.dialer.isReady).toBe(true)
    const errors: string[] = []
    h.dialer.on('error', (e) => errors.push(e.code))
    h.backend.tokenQueue.push({ status: 401, body: { detail: { error: 'session_ended' } } })
    h.transport.emit({ type: 'tokenRejected' })
    await h.scheduler.advance(0)
    expect(errors).toEqual(['session_ended'])
    expect(h.dialer.status).toBe('stopped')
  })

  test('a refused token request: tokenRefreshFailed and error carry the backend sentence, status, request id and detail', async () => {
    const h = make()
    await startReady(h)
    const refreshFailures: TokenRefreshFailedInfo[] = []
    const errors: DialerError[] = []
    h.dialer.on('tokenRefreshFailed', (info) => refreshFailures.push(info))
    h.dialer.on('error', (e) => errors.push(e))
    // non-fatal: retried, reported through tokenRefreshFailed with the refusal's fields
    h.backend.tokenQueue.push({ status: 500, headers: { 'X-Request-Id': 'req_tok_1' }, body: { detail: { error: 'token_unavailable', message: 'The token service is busy.', hint: 'retry' } } })
    h.transport.emit({ type: 'tokenRejected' })
    await h.scheduler.advance(0)
    expect(refreshFailures).toHaveLength(1)
    const soft = refreshFailures[0]?.error
    expect(soft).toBeInstanceOf(DialerError)
    expect(soft).toMatchObject({ code: 'token_unavailable', retryable: true, message: 'The token service is busy.', status: 500, requestId: 'req_tok_1', detail: { hint: 'retry' } })
    expect(refreshFailures[0]?.retryInMs).toBe(5_000)
    // a device error afterwards has no backend answer: the code alone, never the older token refusal
    h.transport.emit({ type: 'deviceError', code: 'connection_failed' })
    await h.scheduler.advance(0)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ code: 'connection_failed', message: 'connection_failed', status: undefined, requestId: undefined, detail: undefined })
    // fatal: the dialer stops, and its error event carries the refusal like a call() rejection would
    await h.scheduler.advance(10_000)
    h.backend.tokenQueue.push({ status: 401, headers: { 'X-Request-Id': 'req_tok_2' }, body: { detail: { error: 'session_ended', message: 'This session ended.' } } })
    h.transport.emit({ type: 'tokenRejected' })
    await h.scheduler.advance(0)
    expect(h.dialer.status).toBe('stopped')
    const fatal = errors.at(-1)
    expect(fatal).toBeInstanceOf(DialerError)
    expect(fatal).toMatchObject({ code: 'session_ended', retryable: false, message: 'This session ended.', status: 401, requestId: 'req_tok_2' })
  })

  test('the microphone error event carries the same sentence as the start() rejection', async () => {
    const h = make()
    h.media.deny = 'NotAllowedError'
    const errors: DialerError[] = []
    h.dialer.on('error', (e) => errors.push(e))
    const p = h.dialer.start()
    await h.scheduler.advance(0)
    const rejected = await p.then(() => null, (e: unknown) => e as DialerError)
    expect(errors).toHaveLength(1)
    expect(errors[0]?.code).toBe('microphone_unavailable')
    expect(errors[0]?.message).toBe(rejected?.message)
    expect(errors[0]?.message).toMatch(/^The microphone could not be used/)
  })

  test('the 11th call fetches a new token first (calls per token)', async () => {
    const h = make()
    h.backend.maxCalls = 1
    await startReady(h)
    const c1 = await h.dialer.call('+13475550100')
    c1.hangup()
    await h.scheduler.advance(0)
    const mintsBefore = h.backend.mints
    await h.dialer.call('+13475550100')
    expect(h.backend.mints).toBe(mintsBefore + 1)
    expect(h.backend.lastProviderRequest?.reason).toBe('call_limit')
  })

  test('a refresh that returns another session during a live call keeps the current one to the call\'s end', async () => {
    const h = make()
    await startReady(h)
    const call = await h.dialer.call('+13475550100')
    h.transport.lastCall().emit({ type: 'accepted' })
    const warnings: string[] = []
    h.dialer.on('warning', (w) => warnings.push(w))
    h.backend.sessionId = 'sess_2'
    await h.scheduler.advance(11 * 60_000)
    expect(warnings).toContain('session_mismatch')
    expect(h.dialer.sessionId).toBe('sess_1')
    call.hangup()
    await h.scheduler.advance(0)
    expect(h.storage.get('ibubbl.dialer.session_id')).toBe('sess_2')
  })

  test('bfcache restore: the device is treated as dead and restarted cleanly', async () => {
    const h = make()
    await startReady(h)
    const mints = h.backend.mints
    h.lifecycle.fire('pagehide', true)
    h.lifecycle.fire('pageshow', true)
    await h.scheduler.advance(0)
    expect(h.transport.destroyCalls).toBeGreaterThanOrEqual(1)
    expect(h.backend.mints).toBe(mints + 1)
    expect(h.backend.lastProviderRequest?.reason).toBe('restart')
    expect(h.dialer.status).toBe('ready')
  })

  test('online runs a pending /calls/end at once', async () => {
    const h = make()
    await startReady(h)
    const call = await h.dialer.call('+13475550100')
    h.transport.lastCall().emit({ type: 'accepted' })
    let fail = true
    h.fetch.route('POST /calls/end', () => (fail ? 'network-error' : { status: 204 }))
    call.hangup()
    await h.scheduler.advance(0)
    expect(h.fetch.count('POST /calls/end')).toBe(1)
    fail = false
    h.lifecycle.fire('online')
    await h.scheduler.advance(0)
    expect(h.fetch.count('POST /calls/end')).toBe(2)
  })

  test('a duplicated tab does not reuse the stored session id', async () => {
    const a = make()
    await startReady(a)
    const b = createHarness()
    harnesses.push(b)
    // Same tab storage (a duplicated tab copies sessionStorage) and the same channel bus.
    b.storage.set('ibubbl.dialer.session_id', 'sess_1')
    const bus = a.channels
    ;(b.platform as { channel: unknown }).channel = bus.create
    const { Dialer } = await import('../../src/index.js')
    const dialer = new Dialer({ tokenProvider: b.backend.provider, _testing: { platform: { ...b.platform, channel: bus.create }, transport: () => Promise.resolve(b.transport), registry: b.registry } } as never)
    const started = dialer.start()
    await b.scheduler.advance(200)
    await started
    expect(b.backend.lastProviderRequest).toEqual({ sessionId: null, reason: 'start' })
    await dialer.destroy()
  })

  test('calls are refused before ready and while one is active (invalid_state)', async () => {
    const h = make()
    await expect(h.dialer.call('+13475550100')).rejects.toMatchObject({ code: 'invalid_state' })
    await startReady(h)
    await h.dialer.call('+13475550100')
    await expect(h.dialer.call('+13475550101')).rejects.toMatchObject({ code: 'invalid_state' })
  })

  test('a slow prepare reply for an earlier call never touches the current one', async () => {
    const h = make()
    await startReady(h)
    let release: (v: unknown) => void = () => {}
    h.backend.prepareQueue.push('hang')
    h.fetch.route('POST /calls/prepare', () => new Promise((resolve) => {
      release = resolve as (v: unknown) => void
    }))
    const p1 = h.dialer.call('+13475550100')
    await h.scheduler.advance(0)
    h.dialer.activeCall?.hangup()
    await expect(p1).resolves.toMatchObject({ closeReason: 'cancelled' })
    const ignoredBefore = h.dialer.getSnapshot().ignoredEvents
    release({ status: 200, body: { attempt_id: 'att_late', line_id: 'line_1', line_number: '+1', to: '+13475550100', contact_name: null } })
    await h.scheduler.advance(0)
    expect(h.dialer.getSnapshot().ignoredEvents).toBe(ignoredBefore + 1)
    expect(h.transport.calls).toHaveLength(0)
  })
})

describe('device hot-swap', () => {
  test('the selected mic disappears mid-call → fallback to default, warning, call stays open, then warningCleared', async () => {
    const h = make()
    await startReady(h)
    const call = await h.dialer.call('+13475550100')
    h.transport.lastCall().emit({ type: 'accepted' })
    await h.dialer.setInputDevice('mic-usb')
    const seen: string[] = []
    call.on('warning', (w) => seen.push(`warning ${w}`))
    call.on('warningCleared', (w) => seen.push(`cleared ${w}`))
    h.media.remove('mic-usb', 'audioinput')
    await h.scheduler.advance(0)
    expect(seen).toEqual(['warning input_device_lost', 'cleared input_device_lost'])
    expect(h.transport.audio.input).toBe('default')
    expect(call.state).toBe('open')
  })

  test('output loss is never raised where output selection is unsupported (Safari)', async () => {
    const h = make()
    await startReady(h)
    h.transport.audio.outputSupported = false
    h.transport.audio.output = 'spk-bt'
    const seen: string[] = []
    h.dialer.on('warning', (w) => seen.push(w))
    h.media.remove('spk-bt', 'audiooutput')
    await h.scheduler.advance(0)
    expect(seen).toEqual([])
    await expect(h.dialer.setOutputDevice('x')).rejects.toMatchObject({ code: 'invalid_state' })
  })
})
