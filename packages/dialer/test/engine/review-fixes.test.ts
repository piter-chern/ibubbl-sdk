// The independent review of c99370f..5847786: one test per finding, on fakes
// that follow @twilio/voice-sdk 2.18.3 (no AudioContext before a Device or the
// click creates one; disconnects delivered a microtask later; connect()
// ignores ringing calls) and backend PR-1's real response shapes.

import { afterEach, describe, expect, test } from 'vitest'
import type { Call } from '../../src/index.js'
import { DisposalRegistry } from '../../src/platform/disposables.js'
import { createHarness, startReady } from '../fakes/harness.js'
import type { Harness } from '../fakes/harness.js'
import { flushMicrotasks } from '../fakes/fake-platform.js'

const all: Harness[] = []
const make = (...a: Parameters<typeof createHarness>) => {
  const h = createHarness(...a)
  all.push(h)
  return h
}
afterEach(async () => {
  for (const h of all.splice(0)) await h.dialer.destroy()
})

async function ring(h: Harness, callId: string | null = 'call_in_1') {
  let call: Call | null = null
  const off = h.dialer.on('incoming', (c) => { call = c })
  const fc = h.transport.ring('+13475550100', callId)
  await h.scheduler.advance(0)
  off()
  return { call: call as unknown as Call, fc }
}

describe('review C3: /calls/live is {calls: [...]}', () => {
  test('live calls from the real shape reach dialer.liveCalls and the liveCalls event', async () => {
    const h = make()
    h.backend.live = [{ id: 'c_elsewhere', direction: 'inbound', line_number: '+19175550111', owned_here: false }]
    const seen: unknown[] = []
    h.dialer.on('liveCalls', (c) => seen.push(c))
    await startReady(h)
    await h.scheduler.advance(0)
    expect(h.dialer.liveCalls).toEqual([{ id: 'c_elsewhere', direction: 'inbound', lineNumber: '+19175550111', ownedHere: false }])
    expect(seen).toHaveLength(1)
  })
})

describe('review 1: the first start() unlocks audio inside the click', () => {
  test('the click creates the shared AudioContext and resumes it synchronously, before any Device exists', async () => {
    const h = make()
    await flushMicrotasks() // the page loaded: the transport was preloaded at new Dialer()
    expect(h.transport.audio.contextExists).toBe(false)
    expect(h.transport.deviceAlive).toBe(false)
    const started = h.dialer.start()
    // Still inside the click: no await yet.
    expect(h.transport.audio.resumes).toBe(1)
    expect(h.transport.audio.contextExists).toBe(true)
    expect(h.transport.audio.state).toBe('running')
    expect(h.silentAudio.plays).toBe(1)
    await h.scheduler.advance(0)
    await started
    expect(h.dialer.audioPlayable).toBe(true)
  })
})

describe('review 2: a stop never cuts a live call', () => {
  test('session ended mid-call: dialer stopped + error, the call goes on, the device is destroyed only after it ends', async () => {
    const h = make()
    await startReady(h)
    const call = await h.dialer.call('+13475550100')
    h.transport.lastCall().emit({ type: 'accepted' })
    const errors: string[] = []
    h.dialer.on('error', (e) => errors.push(e.code))
    h.backend.tokenQueue.push({ status: 401, body: { detail: { error: 'session_ended', message: 'ended' } } })
    h.transport.emit({ type: 'tokenRejected' })
    await h.scheduler.advance(0)
    expect(errors).toEqual(['session_ended'])
    expect(h.dialer.status).toBe('stopped')
    expect(h.transport.destroyCalls).toBe(0)
    // Follow-up 1: this tab left the shared ring at once; the call goes on.
    expect(h.transport.unregisterCalls).toBe(1)
    expect(h.transport.registered).toBe(false)
    await h.scheduler.advance(0)
    expect(call.state).toBe('open')
    // A new ring can't reach this tab now (the real device is unregistered); the dialer ignores its own unregistered event.
    expect(h.dialer.status).toBe('stopped')
    expect(h.transport.lastCall().commands).not.toContain('disconnect')
    h.fetch.requests.length = 0
    call.hangup()
    await h.scheduler.advance(0)
    expect(call.state).toBe('closed')
    // The call still ended on the voice service with the credential it had.
    expect(h.fetch.requests.filter((r) => r.path === '/calls/end')).toHaveLength(1)
    expect(h.fetch.requests.find((r) => r.path === '/calls/end')?.body).toEqual({ attempt_id: 'att_1' })
    expect(h.fetch.requests.find((r) => r.path === '/calls/end')?.headers['Authorization']).toMatch(/^Dialer t_tok/)
    expect(h.transport.destroyCalls).toBe(1)
    expect(h.storage.get('ibubbl.dialer.session_id')).toBeNull()
  })

  test('a malformed tokenProvider answer is retried, never fatal', async () => {
    const d = make()
    let n = 0
    const { Dialer } = await import('../../src/index.js')
    const { FakeVoiceTransport } = await import('../fakes/fake-transport.js')
    const transport = new FakeVoiceTransport(d.order, d.media, d.lifecycle)
    const dialer = new Dialer({
      tokenProvider: async (req: { sessionId: string | null; reason: 'start' }) => (++n === 1 ? ({ garbage: true } as never) : d.backend.provider(req)),
      _testing: { platform: d.platform, transport: () => Promise.resolve(transport), registry: new DisposalRegistry() },
    } as never)
    const codes: string[] = []
    dialer.on('tokenRefreshFailed', ({ error }) => codes.push(error.code))
    const started = dialer.start()
    await d.scheduler.advance(6_000)
    await started
    expect(codes).toEqual(['token_unavailable'])
    expect(dialer.status).toBe('ready')
    await dialer.destroy()
  })
})

describe('review 3 + 11: audio events', () => {
  test('the statechange listener is attached once a Device exists; the first audio event comes at Device creation, before registration', async () => {
    const h = make()
    h.transport.audio.resumable = false
    h.transport.autoRegister = false
    const audio: boolean[] = []
    h.dialer.on('audio', ({ playable }) => audio.push(playable))
    void h.dialer.start().catch(() => {})
    await h.scheduler.advance(0)
    expect(h.transport.deviceAlive).toBe(true)
    expect(h.transport.registered).toBe(false)
    expect(audio[0]).toBe(false)
    h.transport.audio.setState('running')
    h.transport.audio.setState('interrupted')
    expect(audio.slice(-2)).toEqual([true, false])
  })
})

describe('review 5: no call() while a call rings; accepting has a deadline', () => {
  test('call() while a call is incoming is refused (connect() would silently ignore the ring)', async () => {
    const h = make()
    await startReady(h)
    await ring(h)
    await expect(h.dialer.call('+13475550199')).rejects.toMatchObject({ code: 'invalid_state' })
    expect(h.fetch.count('POST /calls/prepare')).toBe(0)
    expect(h.transport.calls).toHaveLength(1)
  })

  test('an accept() the transport never confirms fails after 15 s; the prompt is disarmed', async () => {
    const h = make()
    await startReady(h)
    const { call, fc } = await ring(h)
    const closes: string[] = []
    call.on('closed', ({ reason, error }) => closes.push(`${reason} ${error?.code ?? ''}`.trim()))
    call.accept()
    await h.scheduler.advance(14_999)
    expect(closes).toEqual([])
    await h.scheduler.advance(1)
    expect(closes).toEqual(['failed connection_failed'])
    expect(fc.commands).toContain('disconnect')
    expect(h.lifecycle.prompt).toBeNull()
  })
})

describe('review 6: the token manager is paused while stopped', () => {
  test('after a fatal stop, an hour passes with no mint and no voice token request', async () => {
    const h = make()
    await startReady(h)
    h.backend.tokenQueue.push({ status: 401, body: { detail: { error: 'invalid_credential' } } })
    h.transport.emit({ type: 'tokenRejected' })
    await h.scheduler.advance(0)
    expect(h.dialer.status).toBe('stopped')
    const [m, v] = [h.backend.mints, h.backend.voiceTokens]
    h.lifecycle.fire('visible')
    h.lifecycle.fire('online')
    await h.scheduler.advance(60 * 60_000)
    expect([h.backend.mints, h.backend.voiceTokens]).toEqual([m, v])
    // start() again works (the dead session id is not offered again).
    const again = h.dialer.start()
    await h.scheduler.advance(200)
    await again
    expect(h.dialer.status).toBe('ready')
    expect(h.backend.lastProviderRequest).toEqual({ sessionId: null, reason: 'start' })
  })
})

describe('review 8: re-register is re-armed only by a registration that held', () => {
  test('re-registered and stable for a minute → a later drop gets its one automatic re-register again', async () => {
    const h = make()
    await startReady(h)
    const base = h.transport.registerCalls
    h.transport.emit({ type: 'unregistered' })
    await h.scheduler.advance(10_000)
    expect(h.transport.registerCalls).toBe(base + 1)
    await h.scheduler.advance(61_000)
    h.transport.emit({ type: 'unregistered' })
    await h.scheduler.advance(10_000)
    expect(h.transport.registerCalls).toBe(base + 2)
    expect(h.dialer.status).toBe('ready')
  })
})

describe('review 10: nothing registers after a failed start or a destroy', () => {
  test('mic denied: the token flow may finish, but no Device registers', async () => {
    const h = make()
    h.media.deny = 'NotAllowedError'
    await expect((async () => {
      const p = h.dialer.start()
      await h.scheduler.advance(0)
      await p
    })()).rejects.toMatchObject({ code: 'microphone_unavailable' })
    await h.scheduler.advance(30_000)
    expect(h.transport.registerCalls).toBe(0)
    expect(h.transport.deviceAlive).toBe(false)
  })

  test('destroy() before the transport finished loading: it attaches nothing afterwards', async () => {
    const h = make()
    const { FakeVoiceTransport } = await import('../fakes/fake-transport.js')
    const lateTransport = new FakeVoiceTransport(h.order, h.media, h.lifecycle)
    const registry = new DisposalRegistry()
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const { Dialer } = await import('../../src/index.js')
    const dialer = new Dialer({ tokenProvider: h.backend.provider, _testing: { platform: h.platform, transport: async () => { await gate; return lateTransport }, registry } } as never)
    await dialer.destroy()
    release()
    await flushMicrotasks()
    expect(registry.count()).toBe(0)
    expect(lateTransport.listenerCount()).toBe(0)
    expect(lateTransport.registerCalls).toBe(0)
  })
})
