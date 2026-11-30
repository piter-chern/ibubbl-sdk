// Calling SDK live test on npm 0.2.0 (2026-11-30): the SDK-side findings, one block per finding, on the fakes.

import { afterEach, describe, expect, test } from 'vitest'
import type { Call, DialerError } from '../../src/index.js'
import { CallLimitReachedError } from '../../src/index.js'
import { LIVE_CALLS_POLL_MS } from '../../src/engine/engine.js'
import fixture from '../fixtures/backend-pr1.json'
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
