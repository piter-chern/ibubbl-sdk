// Calling SDK live test on npm 0.2.0 (2026-11-30): the SDK-side findings, one block per finding, on the fakes.

import { afterEach, describe, expect, test } from 'vitest'
import type { Call, DialerError } from '../../src/index.js'
import { CallLimitReachedError } from '../../src/index.js'
import { LIVE_CALLS_POLL_MS } from '../../src/engine/engine.js'
import fixture from '../fixtures/backend-pr1.json'
import { fakeJwt } from '../fakes/fake-backend.js'
import { createHarness, startReady } from '../fakes/harness.js'
import type { Harness } from '../fakes/harness.js'

const all: Harness[] = []
const make = (...a: Parameters<typeof createHarness>) => {
  const h = createHarness(...a)
  all.push(h)
  return h
}
afterEach(async () => {
  for (const h of all.splice(0)) await h.dialer.destroy()
})

async function ring(h: Harness, callId: string) {
  let call: Call | null = null
  const off = h.dialer.on('incoming', (c) => { call = c })
  const fc = h.transport.ring('+13475550100', callId)
  await h.scheduler.advance(0)
  off()
  if (!call) throw new Error('no incoming')
  return { call: call as Call, fc }
}

describe('F2: a shared ring answered elsewhere shows in liveCalls', () => {
  test('rang here, answered in another tab: the server\'s live row is listed with ownedHere false', async () => {
    const h = make()
    await startReady(h)
    const { call, fc } = await ring(h, 'call_in_1')
    h.backend.outcome = 'answered_elsewhere'
    h.backend.live = [{ id: 'call_in_1', direction: 'inbound', line_number: '+19175550111', owned_here: false }]
    const events: string[][] = []
    h.dialer.on('liveCalls', (calls) => events.push(calls.map((c) => `${c.id}:${c.ownedHere ? 'here' : 'elsewhere'}`)))
    fc.emit({ type: 'cancelled' })
    await h.scheduler.advance(0)
    expect(call.closeReason).toBe('answered_elsewhere')
    // finalize() refreshes /calls/live at once; no 30 s wait.
    expect(h.dialer.liveCalls).toEqual([{ id: 'call_in_1', direction: 'inbound', lineNumber: '+19175550111', ownedHere: false }])
    expect(events.at(-1)).toEqual(['call_in_1:elsewhere'])
    // And it stays listed on the next poll (the old code hid it for the whole call: 9 min in the test).
    await h.scheduler.advance(LIVE_CALLS_POLL_MS)
    expect(h.dialer.liveCalls.map((c) => c.id)).toEqual(['call_in_1'])
  })

  test('ignored here, answered elsewhere: listed too', async () => {
    const h = make()
    await startReady(h)
    const { call, fc } = await ring(h, 'call_in_2')
    h.backend.live = [{ id: 'call_in_2', direction: 'inbound', line_number: null, owned_here: false }]
    call.ignore()
    fc.emit({ type: 'cancelled' })
    await h.scheduler.advance(0)
    expect(call.state).toBe('closed')
    expect(h.dialer.liveCalls.map((c) => [c.id, c.ownedHere])).toEqual([['call_in_2', false]])
  })

  test('answered here and hung up: the server\'s stale row for it stays hidden (local state is newer)', async () => {
    const h = make()
    await startReady(h)
    const { call, fc } = await ring(h, 'call_in_3')
    call.accept()
    fc.emit({ type: 'accepted' })
    await h.scheduler.advance(0)
    h.backend.live = [{ id: 'call_in_3', direction: 'inbound', line_number: '+19175550111', owned_here: true }]
    call.hangup()
    await h.scheduler.advance(0)
    expect(call.state).toBe('closed')
    expect(h.dialer.liveCalls).toEqual([])
  })
})

describe('F11: a refused call\'s error event carries the backend\'s sentence', () => {
  test.each([
    ['line_not_allowed', fixture.errors.line_not_allowed],
    ['number_suppressed', fixture.errors.number_suppressed],
    ['idempotency_key_used', fixture.errors.idempotency_key_used],
  ] as const)('%s: call.on(\'error\') and closed.error say what the rejection says', async (code, refusal) => {
    const h = make()
    await startReady(h)
    h.backend.prepareQueue.push({ status: refusal.status, body: refusal.body })
    const promise = h.dialer.call('+13475550100')
    const call = h.dialer.activeCall
    if (!call) throw new Error('no active call while preparing')
    const errors: DialerError[] = []
    const closed: (DialerError | null)[] = []
    call.on('error', (e) => errors.push(e))
    call.on('closed', ({ error }) => closed.push(error))
    const rejection = await promise.then(() => null, (e: unknown) => e as DialerError)
    expect(rejection?.code).toBe(code)
    expect(rejection?.message).toBe(refusal.body.detail.message)
    expect(errors.map((e) => [e.code, e.message, e.status])).toEqual([[code, refusal.body.detail.message, refusal.status]])
    expect(closed.map((e) => e?.message)).toEqual([refusal.body.detail.message])
  })

  test('call_limit_reached: the event is the same class as the rejection, with the same detail', async () => {
    const h = make()
    await startReady(h)
    h.backend.prepareQueue.push({ status: 429, body: fixture.errors.call_limit_reached.body })
    const promise = h.dialer.call('+13475550100')
    const call = h.dialer.activeCall as Call
    const errors: DialerError[] = []
    call.on('error', (e) => errors.push(e))
    const rejection = await promise.then(() => null, (e: unknown) => e as DialerError)
    expect(rejection).toBeInstanceOf(CallLimitReachedError)
    expect(errors[0]).toBeInstanceOf(CallLimitReachedError)
    expect(errors[0]?.message).toBe(rejection?.message)
    expect((errors[0] as CallLimitReachedError).limit).toBe((rejection as CallLimitReachedError).limit)
  })

  test('an error with no backend answer (a transport failure) still carries its code', async () => {
    const h = make()
    await startReady(h)
    const call = await h.dialer.call('+13475550100')
    const errors: string[] = []
    call.on('error', (e) => errors.push(`${e.code}:${e.message}`))
    h.transport.lastCall().emit({ type: 'error', code: 'call_failed', closed: true })
    await h.scheduler.advance(0)
    expect(errors).toEqual(['call_failed:call_failed'])
  })
})

describe('F1 (backend d519ce9): endLiveCall() on this session\'s own outbound call', () => {
  test('sends {call_id} and resolves on 204', async () => {
    const h = make()
    await startReady(h)
    const call = await h.dialer.call('+13475550100')
    h.transport.lastCall().emit({ type: 'accepted' })
    await h.scheduler.advance(0)
    expect(call.id).toBe('call_out_1')
    await expect(h.dialer.endLiveCall('call_out_1')).resolves.toBeUndefined()
    expect(h.fetch.requests.filter((r) => r.path === '/calls/end').map((r) => r.body)).toEqual([{ call_id: 'call_out_1' }])
  })

  test('another tab of the same user owns it: 403 → CallOwnedElsewhereError with the backend\'s sentence', async () => {
    const h = make()
    await startReady(h)
    h.fetch.route('POST /calls/end', () => ({ status: 403, body: fixture.errors.call_owned_elsewhere.body }))
    const err = await h.dialer.endLiveCall('call_elsewhere').then(() => null, (e: unknown) => e as DialerError)
    expect(err?.name).toBe('CallOwnedElsewhereError')
    expect(err?.message).toBe(fixture.errors.call_owned_elsewhere.body.detail.message)
  })
})

/** A tab whose timers were frozen (Safari background tab): the wall clock moves, no timer runs. */
const freeze = (h: Harness, ms: number) => { h.scheduler.now += ms }
const VOICE_TTL_MS = 600_000

function watchWarnings(h: Harness) {
  const seen: string[] = []
  h.dialer.on('warning', (w) => seen.push(`+${w}`))
  h.dialer.on('warningCleared', (w) => seen.push(`-${w}`))
  return seen
}

describe('F5: a tab woken after its voice token lapsed re-registers instead of claiming ready', () => {
  test('visible + resume + pageshow of one wake: registration_lost, degraded, one fresh token, one register on the same device, then ready', async () => {
    const h = make()
    await startReady(h)
    const warnings = watchWarnings(h)
    const registers = h.transport.registerCalls
    const voiceTokens = h.backend.voiceTokens
    freeze(h, VOICE_TTL_MS + 60_000)
    h.lifecycle.fire('visible')
    h.lifecycle.fire('resume')
    h.lifecycle.fire('pageshow')
    expect(h.dialer.status).toBe('degraded')
    expect(h.dialer.isReady).toBe(false)
    expect(warnings).toEqual(['+registration_lost'])
    await h.scheduler.advance(0)
    expect(h.backend.voiceTokens).toBe(voiceTokens + 1)
    expect(h.transport.registerCalls).toBe(registers + 1)
    // Registered with the fresh voice token, not the lapsed one.
    expect(h.transport.tokens.at(-1)).toBe(fakeJwt(h.backend.voiceTokens))
    expect(h.transport.destroyCalls).toBe(0)
    expect(h.dialer.status).toBe('ready')
    expect(warnings).toEqual(['+registration_lost', '-registration_lost'])
  })

  test('the token is still valid: no warning, no re-register (today\'s wall-clock refresh only)', async () => {
    const h = make()
    await startReady(h)
    const warnings = watchWarnings(h)
    const registers = h.transport.registerCalls
    freeze(h, 2 * 60_000)
    h.lifecycle.fire('visible')
    await h.scheduler.advance(0)
    expect(h.dialer.status).toBe('ready')
    expect(warnings).toEqual([])
    expect(h.transport.registerCalls).toBe(registers)
  })

  test('woken with no visibility event: the late token timer notices the lapse', async () => {
    const h = make()
    await startReady(h)
    const warnings = watchWarnings(h)
    const registers = h.transport.registerCalls
    freeze(h, VOICE_TTL_MS + 60_000)
    await h.scheduler.advance(0)
    expect(warnings).toEqual(['+registration_lost', '-registration_lost'])
    expect(h.transport.registerCalls).toBe(registers + 1)
    expect(h.dialer.status).toBe('ready')
  })

  test('an answered call live: the call and the registration under it are left alone, the token is refreshed', async () => {
    const h = make()
    await startReady(h)
    const call = await h.dialer.call('+13475550100')
    h.transport.lastCall().emit({ type: 'accepted' })
    await h.scheduler.advance(0)
    const warnings = watchWarnings(h)
    const registers = h.transport.registerCalls
    const tokens = h.transport.tokens.length
    freeze(h, VOICE_TTL_MS + 60_000)
    h.lifecycle.fire('visible')
    await h.scheduler.advance(0)
    expect(call.state).toBe('open')
    expect(warnings).toEqual([])
    expect(h.transport.registerCalls).toBe(registers)
    expect(h.transport.tokens.length).toBeGreaterThan(tokens)
  })

  test('the device drops its registration because the token lapsed: recovered without using the one automatic re-register', async () => {
    const h = make()
    await startReady(h)
    const warnings = watchWarnings(h)
    freeze(h, VOICE_TTL_MS + 60_000)
    h.transport.emit({ type: 'unregistered' })
    expect(warnings).toEqual(['+registration_lost'])
    await h.scheduler.advance(0)
    expect(h.dialer.status).toBe('ready')
    // A later real loss still gets its automatic re-register (it wasn't used by the lapse).
    const registers = h.transport.registerCalls
    h.transport.emit({ type: 'unregistered' })
    await h.scheduler.advance(15_000)
    expect(h.transport.registerCalls).toBe(registers + 1)
    expect(h.dialer.status).toBe('ready')
  })

  test('the page shown at load (not from bfcache) before start() does nothing', async () => {
    const h = make()
    h.lifecycle.fire('pageshow')
    expect(h.dialer.getSnapshot().ignoredEvents).toBe(0)
  })
})

describe('F7 follow-up: back online without a registration registers at once', () => {
  test('offline, the device lost its registration, online → register now (not after the re-register timer)', async () => {
    const h = make()
    await startReady(h)
    h.lifecycle.fire('offline')
    h.transport.emit({ type: 'unregistered' })
    expect(h.dialer.status).toBe('degraded')
    const registers = h.transport.registerCalls
    h.lifecycle.fire('online')
    await h.scheduler.advance(0)
    expect(h.transport.registerCalls).toBe(registers + 1)
    expect(h.dialer.status).toBe('ready')
    // The re-register timer was dropped: no second register.
    await h.scheduler.advance(15_000)
    expect(h.transport.registerCalls).toBe(registers + 1)
  })
})

describe('the last call ends while the dialer is online but unregistered: register at once', () => {
  test('offline during a call → registration_lost → online (its register never completes) → call ends → register now → ready', async () => {
    const h = make()
    await startReady(h)
    const call = await h.dialer.call('+13475550100')
    const fc = h.transport.lastCall()
    fc.emit({ type: 'accepted' })
    await h.scheduler.advance(0)
    const seen: string[] = []
    h.dialer.on('warning', (w) => seen.push(`+${w}`))
    h.dialer.on('warningCleared', (w) => seen.push(`-${w}`))
    h.dialer.on('ready', () => seen.push('ready'))

    // Offline mid-call: the device drops, its one automatic re-register fails, registration_lost.
    h.lifecycle.fire('offline')
    h.transport.emit({ type: 'unregistered' })
    h.transport.failRegister = true
    await h.scheduler.advance(15_000)
    expect(seen).toEqual(['+offline', '+registration_lost'])

    // Back online during the call: the register goes out but the device never confirms it.
    h.transport.autoRegister = false
    const registers = h.transport.registerCalls
    h.lifecycle.fire('online')
    await h.scheduler.advance(0)
    expect(h.transport.registerCalls).toBe(registers + 1)
    expect(h.dialer.status).toBe('degraded')
    expect(seen).toEqual(['+offline', '+registration_lost', '-offline'])

    // The call ends: register again at once (same device, no destroy), back to ready.
    h.transport.autoRegister = true
    const destroys = h.transport.destroyCalls
    call.hangup()
    await h.scheduler.advance(0)
    expect(h.transport.registerCalls).toBe(registers + 2)
    expect(h.transport.destroyCalls).toBe(destroys)
    expect(h.dialer.status).toBe('ready')
    expect(seen).toEqual(['+offline', '+registration_lost', '-offline', '-registration_lost'])
    // Nothing else is pending: no further register later.
    await h.scheduler.advance(15_000)
    expect(h.transport.registerCalls).toBe(registers + 2)
  })

  test('a call ending while still registered registers nothing', async () => {
    const h = make()
    await startReady(h)
    const call = await h.dialer.call('+13475550100')
    h.transport.lastCall().emit({ type: 'accepted' })
    await h.scheduler.advance(0)
    const registers = h.transport.registerCalls
    call.hangup()
    await h.scheduler.advance(15_000)
    expect(h.transport.registerCalls).toBe(registers)
    expect(h.dialer.status).toBe('ready')
  })
})

describe('F7: a network blip during a call', () => {
  async function answered(h: Harness) {
    await startReady(h)
    const call = await h.dialer.call('+13475550100')
    const fc = h.transport.lastCall()
    fc.emit({ type: 'accepted' })
    await h.scheduler.advance(0)
    return { call, fc }
  }

  test('device connection errors while the call recovers are logged, not emitted as dialer errors', async () => {
    const h = make()
    const { call, fc } = await answered(h)
    const errors: string[] = []
    h.dialer.on('error', (e) => errors.push(e.code))
    h.lifecycle.fire('offline')
    fc.emit({ type: 'reconnecting' })
    h.transport.emit({ type: 'deviceError', code: 'connection_failed' })
    h.lifecycle.fire('online')
    h.transport.emit({ type: 'deviceError', code: 'connection_failed' })
    await h.scheduler.advance(20_000)
    // Still reconnecting (the call is answered), back online: suppressed too.
    h.transport.emit({ type: 'deviceError', code: 'connection_failed' })
    fc.emit({ type: 'reconnected' })
    expect(call.state).toBe('open')
    expect(errors).toEqual([])
    expect(h.logs.filter((l) => l.entry.event === 'dialer.error' && l.entry.fields?.['suppressed'] === true)).toHaveLength(3)
  })

  test('with no call and the dialer ready, a device connection error is still reported', async () => {
    const h = make()
    await startReady(h)
    const errors: string[] = []
    h.dialer.on('error', (e) => errors.push(e.code))
    h.transport.emit({ type: 'deviceError', code: 'connection_failed' })
    expect(errors).toEqual(['connection_failed'])
  })

  test('Safari\'s flap: reconnecting → reconnected, then another pair within 140 ms → one reconnecting and one reconnected', async () => {
    const h = make()
    const { call, fc } = await answered(h)
    const events: string[] = []
    call.on('reconnecting', () => events.push('reconnecting'))
    call.on('reconnected', () => events.push('reconnected'))
    call.on('state', (s) => events.push(`state ${s}`))
    fc.emit({ type: 'reconnecting' })
    await h.scheduler.advance(20_000)
    fc.emit({ type: 'reconnected' })
    await h.scheduler.advance(10)
    fc.emit({ type: 'reconnecting' })
    await h.scheduler.advance(140)
    fc.emit({ type: 'reconnected' })
    await h.scheduler.advance(1_000)
    expect(events).toEqual(['state reconnecting', 'reconnecting', 'state open', 'reconnected'])
    expect(call.state).toBe('open')
  })
})
