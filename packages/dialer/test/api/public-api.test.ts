// Plan §6A "Public-API integration tests": through new Dialer() and nothing
// internal, on the fakes; each asserts the exact public event sequence and
// exactly one `closed`.

import { describe, expect, test } from 'vitest'
import type { Call } from '../../src/index.js'
import { RECONNECT_GRACE_MS } from '../../src/state/call-machine.table.js'
import { createHarness, startReady } from '../fakes/harness.js'

function record(call: Call): string[] {
  const out: string[] = []
  call.on('state', (s, prev) => out.push(`state ${s}${prev ? ` (was ${prev})` : ''}`))
  call.on('accepted', () => out.push('accepted'))
  call.on('reconnecting', () => out.push('reconnecting'))
  call.on('reconnected', () => out.push('reconnected'))
  call.on('mute', (m) => out.push(`mute ${m}`))
  call.on('warning', (w) => out.push(`warning ${w}`))
  call.on('warningCleared', (w) => out.push(`warningCleared ${w}`))
  call.on('error', (e) => out.push(`error ${e.code}`))
  call.on('closed', ({ reason, error }) => out.push(`closed ${reason}${error ? ` ${error.code}` : ''}`))
  return out
}

describe('public API', () => {
  test('1. outbound: connecting → ringing → open → mute → device switch → drop → recovery → hangup → closed completed', async () => {
    const h = createHarness()
    await startReady(h)
    expect(h.dialer.isReady).toBe(true)
    const call = await h.dialer.call('(347) 555-0100')
    expect(call.state).toBe('connecting')
    expect(call.remoteNumber).toBe('+13475550100')
    expect(call.lineNumber).toBe('+19175550111')
    const events = record(call)
    const fc = h.transport.lastCall()
    fc.emit({ type: 'ringing', earlyMedia: false })
    fc.emit({ type: 'accepted' })
    call.mute(true)
    call.mute(false)
    await h.dialer.setOutputDevice('spk-bt')
    await h.dialer.setInputDevice('mic-usb')
    fc.emit({ type: 'warning', name: 'ice-connectivity-lost' })
    fc.emit({ type: 'reconnecting' })
    // Shown once it lasts RECONNECT_GRACE_MS (a shorter blip shows nothing: live test F7).
    await h.scheduler.advance(RECONNECT_GRACE_MS)
    fc.emit({ type: 'reconnected' })
    fc.emit({ type: 'warningCleared', name: 'ice-connectivity-lost' })
    call.hangup()
    await h.scheduler.advance(0)
    expect(events).toEqual([
      'state ringing (was connecting)',
      'state open (was ringing)', 'accepted',
      'mute true', 'mute false',
      'warning ice-connectivity-lost',
      'state reconnecting (was open)', 'reconnecting',
      'state open (was reconnecting)', 'reconnected',
      'warningCleared ice-connectivity-lost',
      'state closed (was open)', 'closed completed',
    ])
    expect(call.state).toBe('closed')
    expect(call.id).toBe('call_out_1')
    expect(h.dialer.activeCall).toBeNull()
    expect(h.fetch.count('POST /calls/end')).toBe(1)
    await h.dialer.destroy()
  })

  test('2. a drop that outlasts the 30 s hold → closed failed (connection_failed), nothing after', async () => {
    const h = createHarness()
    await startReady(h)
    const call = await h.dialer.call('+13475550100')
    const events = record(call)
    const fc = h.transport.lastCall()
    fc.emit({ type: 'accepted' })
    fc.emit({ type: 'audioArrived' })
    fc.emit({ type: 'reconnecting' })
    await h.scheduler.advance(36_000)
    fc.emit({ type: 'reconnected' })
    fc.emit({ type: 'disconnected', cause: 'remote' })
    expect(events).toEqual([
      'state open (was connecting)', 'accepted',
      'state reconnecting (was open)', 'reconnecting',
      'error connection_failed', 'state closed (was reconnecting)', 'closed failed connection_failed',
    ])
    expect(events.filter((e) => e.startsWith('closed'))).toHaveLength(1)
    await h.dialer.destroy()
  })

  test('3. inbound: incoming → accept() → open → caller hangs up → closed completed', async () => {
    const h = createHarness()
    await startReady(h)
    let incoming: Call | null = null
    let events: string[] = []
    h.dialer.on('incoming', (c) => {
      incoming = c
      events = record(c)
    })
    const fc = h.transport.ring('+13475550100', 'call_in_7')
    await h.scheduler.advance(0)
    const call = incoming as unknown as Call
    expect(call.state).toBe('ringing')
    expect(call.id).toBe('call_in_7')
    expect(call.contactName).toBe('Casey Caller')
    call.accept()
    fc.emit({ type: 'accepted' })
    fc.emit({ type: 'disconnected', cause: 'remote' })
    await h.scheduler.advance(0)
    expect(events).toEqual(['state ringing', 'state open (was ringing)', 'accepted', 'state closed (was open)', 'closed completed'])
    expect(fc.commands).toContain('accept')
    expect(h.fetch.count('POST /calls/*/answered')).toBe(1)
    await h.dialer.destroy()
  })

  test('4. answered in another tab (cancel + outcome answered_elsewhere) → closed answered_elsewhere, no accepted', async () => {
    const h = createHarness()
    await startReady(h)
    let events: string[] = []
    h.dialer.on('incoming', (c) => {
      events = record(c)
    })
    const fc = h.transport.ring('+13475550100', 'call_in_8')
    await h.scheduler.advance(0)
    fc.emit({ type: 'cancelled' })
    await h.scheduler.advance(0)
    expect(events).toEqual(['state ringing', 'state closed (was ringing)', 'closed answered_elsewhere'])
    expect(h.fetch.count('POST /calls/end')).toBe(0)
    await h.dialer.destroy()
  })
})
