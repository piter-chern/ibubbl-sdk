// First-integrator review (2026-11-29) findings F10, F11 and F13, on the fakes.

import { afterEach, describe, expect, test } from 'vitest'
import type { Call } from '../../src/index.js'
import { LIVE_CALLS_POLL_MS } from '../../src/engine/engine.js'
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

describe('F10: an outbound call gets its id by open, and keeps it in closed', () => {
  test('the by-attempt lookup at ringing finds nothing yet (404) and is retried; the id arrives with a snapshot change', async () => {
    const h = make()
    await startReady(h)
    let n = 0
    h.fetch.route('GET /calls/by-attempt/*', () => (++n === 1 ? { status: 404, body: { detail: { error: 'not_found', message: 'No call yet.' } } } : { status: 200, body: { id: 'call_out_9', direction: 'outbound', line_id: 'line_1', line_number: '+19175550111', contact_name: null, status: 'ringing' } }))
    const call = await h.dialer.call('+13475550100')
    const fc = h.transport.lastCall()
    const snaps: (string | null)[] = []
    h.dialer.subscribe(() => snaps.push(h.dialer.getSnapshot().activeCall?.id ?? null))
    fc.emit({ type: 'ringing', earlyMedia: true })
    await h.scheduler.advance(0)
    expect(call.id).toBeNull()
    await h.scheduler.advance(1_500)
    expect(call.id).toBe('call_out_9')
    expect(snaps).toContain('call_out_9')
    fc.emit({ type: 'accepted' })
    let closedId: string | null = 'unset'
    call.on('closed', () => { closedId = call.id })
    call.hangup()
    await h.scheduler.advance(0)
    expect(closedId).toBe('call_out_9')
  })

  test('no ringing event at all: the lookup happens at open', async () => {
    const h = make()
    await startReady(h)
    const call = await h.dialer.call('+13475550100')
    expect(h.fetch.count('GET /calls/by-attempt/*')).toBe(0)
    h.transport.lastCall().emit({ type: 'accepted' })
    await h.scheduler.advance(0)
    expect(call.id).toBe('call_out_1')
  })

  test('ringing and open both asking means one lookup at a time, not two', async () => {
    const h = make()
    await startReady(h)
    h.fetch.route('GET /calls/by-attempt/*', () => new Promise(() => {}))
    await h.dialer.call('+13475550100')
    const fc = h.transport.lastCall()
    fc.emit({ type: 'ringing', earlyMedia: false })
    fc.emit({ type: 'accepted' })
    await h.scheduler.advance(0)
    expect(h.fetch.count('GET /calls/by-attempt/*')).toBe(1)
  })
})

describe('F11: no false no_audio; it clears once audio flows', () => {
  test('audio that flows after the answer means no warning at all', async () => {
    const h = make()
    await startReady(h)
    const call = await h.dialer.call('+13475550100')
    const warnings: string[] = []
    call.on('warning', (w) => warnings.push(w))
    const fc = h.transport.lastCall()
    fc.emit({ type: 'ringing', earlyMedia: true })
    fc.emit({ type: 'accepted' })
    fc.emit({ type: 'audioArrived' })
    await h.scheduler.advance(30_000)
    expect(warnings).toEqual([])
    expect(call.warnings).toEqual([])
  })

  test('raised after 10 s without audio, then cleared (warningCleared) the moment audio arrives', async () => {
    const h = make()
    await startReady(h)
    const call = await h.dialer.call('+13475550100')
    const seen: string[] = []
    call.on('warning', (w) => seen.push(`+${w}`))
    call.on('warningCleared', (w) => seen.push(`-${w}`))
    const fc = h.transport.lastCall()
    fc.emit({ type: 'accepted' })
    await h.scheduler.advance(10_000)
    expect(call.warnings).toEqual(['no_audio'])
    fc.emit({ type: 'audioArrived' })
    expect(seen).toEqual(['+no_audio', '-no_audio'])
    expect(call.warnings).toEqual([])
  })
})

describe('F13: liveCalls lists this tab\'s own call at once; other tabs come from the poll', () => {
  test('own outbound call listed at open (with its id), gone at hang-up; no server round trip needed', async () => {
    const h = make()
    await startReady(h)
    const lists: string[][] = []
    h.dialer.on('liveCalls', (c) => lists.push(c.map((x) => `${x.id}:${x.ownedHere ? 'here' : 'elsewhere'}`)))
    const call = await h.dialer.call('+13475550100')
    expect(h.dialer.liveCalls).toEqual([])
    h.transport.lastCall().emit({ type: 'accepted' })
    await h.scheduler.advance(0)
    expect(h.dialer.liveCalls).toEqual([{ id: 'call_out_1', direction: 'outbound', lineNumber: '+19175550111', ownedHere: true }])
    expect(h.dialer.liveCalls).toBe(h.dialer.liveCalls)
    call.hangup()
    await h.scheduler.advance(0)
    expect(h.dialer.liveCalls).toEqual([])
    expect(lists).toEqual([['call_out_1:here'], []])
  })

  test('own inbound call listed at answer, not ~18 s later', async () => {
    const h = make()
    await startReady(h)
    let call: Call | null = null
    h.dialer.on('incoming', (c) => { call = c })
    const fc = h.transport.ring('+13475550100', 'call_in_5')
    await h.scheduler.advance(0)
    ;(call as unknown as Call).accept()
    fc.emit({ type: 'accepted' })
    expect(h.dialer.liveCalls.map((c) => [c.id, c.direction, c.ownedHere])).toEqual([['call_in_5', 'inbound', true]])
  })

  test('another tab\'s call appears within one poll; the server\'s row for this tab\'s own call is not duplicated', async () => {
    const h = make()
    await startReady(h)
    const call = await h.dialer.call('+13475550100')
    h.transport.lastCall().emit({ type: 'accepted' })
    await h.scheduler.advance(0)
    h.backend.live = [
      { id: 'call_out_1', direction: 'outbound', line_number: '+19175550111', owned_here: true },
      { id: 'call_other_tab', direction: 'inbound', line_number: '+19175550122', owned_here: false },
    ]
    await h.scheduler.advance(LIVE_CALLS_POLL_MS)
    expect(h.dialer.liveCalls.map((c) => `${c.id}:${c.ownedHere ? 'here' : 'elsewhere'}`)).toEqual(['call_out_1:here', 'call_other_tab:elsewhere'])
    call.hangup()
    await h.scheduler.advance(0)
    // The server still lists the ended call for a moment: local state wins.
    expect(h.dialer.liveCalls.map((c) => c.id)).toEqual(['call_other_tab'])
  })
})
