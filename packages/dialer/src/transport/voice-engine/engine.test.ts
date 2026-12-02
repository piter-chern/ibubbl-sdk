import { EventEmitter } from 'node:events'
import { describe, expect, test } from 'vitest'
import { bindCall } from '../../engine/call-runner.js'
import { silentLog } from '../../log/logger.js'
import { DisposalRegistry } from '../../platform/disposables.js'
import { startInboundCall, startOutboundCall, transitionCall } from '../../state/call-machine.js'
import type { CallEvent, CallModel } from '../../state/call-machine.js'
import type { Effect } from '../../state/effects.js'
import type { TransportCallEvent, TransportDeviceEvent } from '../voice-transport.js'
import { readCallId, EngineCallHandle } from './engine-call.js'
import type { EngineCallLike, EngineSdkLike } from './engine-call.js'
import { classifyEngineError, isCallOutcomeCode, mapEngineError, TOKEN_DEAD_CODES, ENGINE_ERROR_TABLE } from './engine-errors.js'
import { closeReason } from '@ibubbl/dialer-protocol'
import { createLog } from '../../log/logger.js'
import type { LogEntry } from '../../log/logger.js'
import { CALL_SIGNALING_HOLD_MS, CLOSE_PROTECTION_MESSAGE, createVoiceEngineTransport, deviceOptions } from './engine-transport.js'
import { resendPresence } from './engine-internals.js'

// ---------------------------------------------------------------------------
// Fake SDK objects (the shape of @twilio/voice-sdk 2.18.3's Call / Device)
// ---------------------------------------------------------------------------

class FakeEngineCall extends EventEmitter implements EngineCallLike {
  _status = 'pending'
  _mediaHandler = { status: 'open', closes: 0, close() { this.status = 'closed'; this.closes += 1 } }
  _mediaReconnectBackoff = { resets: 0, reset() { this.resets += 1 } }
  calls: string[] = []
  constructor(readonly parameters: Record<string, string> = {}, readonly customParameters: Map<string, string> = new Map()) {
    super()
  }
  accept() { this.calls.push('accept') }
  ignore() { this.calls.push('ignore'); this._status = 'closed' }
  disconnect() {
    this.calls.push('disconnect')
    if (this._status === 'closed') return
    this._status = 'closed'
    this.emit('disconnect', this)
  }
  mute(m?: boolean) { this.calls.push(`mute:${m}`); this.emit('mute', m, this) }
  sendDigits(d: string) { this.calls.push(`digits:${d}`) }
  status() { return this._status }
}

type FakeCtx = { state: string; resume(): Promise<void>; addEventListener(t: string, f: () => void): void; removeEventListener(t: string, f: () => void): void }

/** Like 2.18.3's Device: `audioContext` is a static getter over `_audioContext`, which only
 *  `_getOrCreateAudioContext()` creates — and the constructor calls it (device.js 34-36, 92-101, 504). */
class FakeDevice extends EventEmitter {
  static _audioContext: FakeCtx | undefined
  static _makeContext: (() => FakeCtx) | null = null
  static get audioContext(): FakeCtx | undefined {
    return FakeDevice._audioContext
  }
  static _getOrCreateAudioContext(): FakeCtx | undefined {
    if (!FakeDevice._audioContext && FakeDevice._makeContext) FakeDevice._audioContext = FakeDevice._makeContext()
    return FakeDevice._audioContext
  }
  static instances: FakeDevice[] = []
  state = 'unregistered'
  tokens: string[] = []
  connected: { params: Record<string, string> }[] = []
  nextCall: Promise<EngineCallLike> | null = null
  destroyed = false
  audio = {
    incomingEnabled: true,
    incoming(on?: boolean) { if (on !== undefined) this.incomingEnabled = on; return this.incomingEnabled },
    isOutputSelectionSupported: true,
    inputDevice: { deviceId: 'default' } as { deviceId: string } | null,
    setInputDevice(id: string) { this.inputDevice = { deviceId: id }; return Promise.resolve() },
    speakerDevices: { ids: new Set([{ deviceId: 'default' }]), set(id: string | string[]) { this.ids = new Set([{ deviceId: String(id) }]); return Promise.resolve() }, get() { return this.ids } },
  }
  registerCalls = 0
  constructor(token: string, readonly options: Record<string, unknown>) {
    super()
    this.tokens.push(token)
    FakeDevice.instances.push(this)
    FakeDevice._getOrCreateAudioContext()
  }
  register() {
    // Like 2.18.3: register() throws unless unregistered (device.js register).
    if (this.state !== 'unregistered') return Promise.reject(new Error(`InvalidStateError: ${this.state}`))
    this.registerCalls += 1
    this.state = 'registered'
    this.emit('registered')
    return Promise.resolve()
  }
  unregisterCalls = 0
  unregister() {
    // Like 2.18.3: unregister() throws unless registered (device.js unregister).
    if (this.state !== 'registered') return Promise.reject(new Error(`InvalidStateError: ${this.state}`))
    this.unregisterCalls += 1
    this.state = 'unregistered'
    this.emit('unregistered')
    return Promise.resolve()
  }
  updateToken(t: string) { this.tokens.push(t) }
  /** Private in 2.18.3 (tripwire): sends the registration message again and restarts its 30 s timer. */
  presenceSent: boolean[] = []
  _sendPresence(presence: boolean) {
    this.presenceSent.push(presence)
    return Promise.resolve()
  }
  connect(o: { params: Record<string, string> }) {
    this.connected.push(o)
    return this.nextCall ?? Promise.resolve(new FakeEngineCall())
  }
  destroy() { this.destroyed = true }
}

function fakeSdk(): EngineSdkLike & { Logger: { methodFactory: (...a: unknown[]) => (...args: unknown[]) => void; rebuild: () => void; lines: unknown[][]; warn?: ((...args: unknown[]) => void) | undefined } } {
  FakeDevice.instances = []
  const ctx = new EventTarget() as EventTarget & { state: string; resume(): Promise<void> }
  ctx.state = 'suspended'
  ctx.resume = () => {
    ctx.state = 'running'
    ctx.dispatchEvent(new Event('statechange'))
    return Promise.resolve()
  }
  FakeDevice._audioContext = undefined
  FakeDevice._makeContext = () => ctx
  const Logger = {
    lines: [] as unknown[][],
    methodFactory(name: unknown) {
      return (...args: unknown[]) => Logger.lines.push([name, ...args])
    },
    rebuild() {
      Logger.warn = Logger.methodFactory('warn')
    },
    warn: undefined as ((...args: unknown[]) => void) | undefined,
  }
  return { Device: FakeDevice, Logger }
}

async function transport(debugLog = false) {
  const sdk = fakeSdk()
  const t = await createVoiceEngineTransport({ log: silentLog, registry: new DisposalRegistry(), loadSdk: () => Promise.resolve(sdk), now: () => 0 })
  const events: TransportDeviceEvent[] = []
  t.on((e) => events.push(e))
  await t.register('jwt1', { closeProtection: true, debugLog })
  return { sdk, t, events, device: FakeDevice.instances[0] as FakeDevice }
}

const tick = () => new Promise<void>((r) => queueMicrotask(r))

/** A handle wired into the real call machine: public events and effects out. */
function pipeline(handle: EngineCallHandle, start: { state: CallModel }) {
  let model = start.state
  const effects: Effect[] = []
  bindCall(model.callRef, handle, () => 0, (event: CallEvent) => {
    const r = transitionCall(model, event)
    model = r.state
    effects.push(...r.effects)
  })
  const publicEvents = () => effects.filter((e): e is Extract<Effect, { kind: 'emit' }> => e.kind === 'emit').map((e) => (e.target === 'call' ? e.event.name : ''))
  return { effects, publicEvents, model: () => model, command: (e: CallEvent) => { const r = transitionCall(model, e); model = r.state; effects.push(...r.effects) } }
}

describe('device', () => {
  test('Device options are pinned: warn logs, 60 s token lead, close protection, precise codes, the 30 s hold (lab F6: keeps a ring alive across a reload), no edge', () => {
    const o = deviceOptions({ closeProtection: true, debugLog: false }, 'x')
    expect(o).toEqual({
      logLevel: 'warn', tokenRefreshMs: 60_000, closeProtection: CLOSE_PROTECTION_MESSAGE, appName: 'ibubbl-sdk', appVersion: 'x',
      enableImprovedSignalingErrorPrecision: true, maxCallSignalingTimeoutMs: 30_000,
    })
    expect(CALL_SIGNALING_HOLD_MS).toBe(30_000)
    expect('edge' in o).toBe(false)
    expect(deviceOptions({ closeProtection: false, debugLog: false }, 'x')['closeProtection']).toBe(false)
  })

  test('one Device: created on the first register, token updated after', async () => {
    const { t, device, events } = await transport()
    expect(FakeDevice.instances).toHaveLength(1)
    await t.register('jwt2', { closeProtection: true, debugLog: false })
    t.updateToken('jwt3')
    expect(device.tokens).toEqual(['jwt1', 'jwt2', 'jwt3'])
    // The second register() found the Device registered: it re-affirms (live test F5), it doesn't re-create.
    expect(events.map((e) => e.type)).toEqual(['deviceCreated', 'registered', 'registered'])
    t.destroy()
    expect(device.destroyed).toBe(true)
    t.updateToken('after')
    t.destroy()
  })

  test('device events become iBubbl events; token codes → tokenRejected; other codes mapped; no SDK code leaks', async () => {
    const { device, events } = await transport()
    device.emit('registering')
    device.emit('unregistered')
    device.emit('tokenWillExpire')
    for (const code of TOKEN_DEAD_CODES) device.emit('error', { code })
    device.emit('error', { code: 31005 })
    device.emit('error', { code: 99999 })
    device.emit('error', null)
    expect(events.slice(2)).toEqual([
      { type: 'registering' }, { type: 'unregistered' }, { type: 'tokenWillExpire' },
      ...[...TOKEN_DEAD_CODES].map(() => ({ type: 'tokenRejected' })),
      { type: 'deviceError', code: 'connection_failed' }, { type: 'deviceError', code: 'unknown_error' }, { type: 'deviceError', code: 'unknown_error' },
    ])
    expect(JSON.stringify(events)).not.toMatch(/31005|99999|twilio/i)
  })

  test('incoming: the caller and the backend call id; ignore() is local only', async () => {
    const { device, events } = await transport()
    const call = new FakeEngineCall({ From: '+13475550100', CallSid: 'CA00000000000000000000000000000000' }, new Map([['callId', 'call_1']]))
    device.emit('incoming', call)
    const incoming = events.find((e) => e.type === 'incoming')
    if (incoming?.type !== 'incoming') throw new Error('no incoming')
    expect([incoming.call.remoteNumber, incoming.call.callId, incoming.call.direction]).toEqual(['+13475550100', 'call_1', 'inbound'])
    incoming.call.ignore()
    expect(call.calls).toEqual(['ignore'])
    expect(JSON.stringify(incoming.call)).not.toContain('CA0000')
  })

  test('readCallId never throws', () => {
    expect(readCallId({ customParameters: { get() { throw new Error('x') } } } as never)).toBeNull()
    expect(readCallId({ customParameters: new Map([['callId', '']]) } as never)).toBeNull()
  })

  test('connect: the prepared attempt goes as a param; a Device refusal is a closed error; disconnect() before the call exists is kept', async () => {
    const { t, device } = await transport()
    const h = t.connect({ attemptId: 'att_1', to: '+13475550100' })
    expect(device.connected).toEqual([{ params: { ibAttempt: 'att_1', To: '+13475550100' } }])
    expect(h.status()).toBe('connecting')
    let resolve: (c: EngineCallLike) => void = () => {}
    device.nextCall = new Promise((r) => { resolve = r })
    const pending = t.connect({ attemptId: 'att_2', to: '+1' })
    pending.disconnect()
    const call = new FakeEngineCall()
    call._status = 'connecting'
    resolve(call)
    await tick()
    await tick()
    expect(call.calls).toEqual(['disconnect'])
    device.nextCall = Promise.reject(Object.assign(new Error('x'), { code: 31402 }))
    const refused = t.connect({ attemptId: 'att_3', to: '+1' })
    const seen: TransportCallEvent[] = []
    refused.on((e) => seen.push(e))
    await tick()
    await tick()
    expect(seen).toEqual([{ type: 'error', code: 'microphone_unavailable', closed: true }])
    expect(refused.status()).toBe('closed')
    t.destroy()
    const none = t.connect({ attemptId: 'att_4', to: '+1' })
    const after: TransportCallEvent[] = []
    none.on((e) => after.push(e))
    await tick()
    await tick()
    expect(after[0]).toMatchObject({ type: 'error', closed: true })
  })

  test('debugLog forwards the SDK\'s warn lines scrubbed (no JWT, number masked)', async () => {
    const { sdk, events } = await transport(true)
    sdk.Logger.warn?.('socket error', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlc2lnbmF0dXJl', 'dialing +13475550100')
    const log = events.find((e) => e.type === 'log')
    if (log?.type !== 'log') throw new Error('no log')
    expect(log.line).not.toContain('eyJ')
    expect(log.line).toContain('•••• 0100')
  })

  test('audio routing: the SDK\'s AudioContext, its statechange, resume, ringtone and devices', async () => {
    const { t, device } = await transport()
    expect(t.audio.audioContextState()).toBe('suspended')
    const states: string[] = []
    const off = t.audio.onAudioContextStateChange((s) => states.push(s))
    await t.audio.resumeAudioContext()
    expect(states).toEqual(['running'])
    off()
    expect(t.audio.setIncomingSound(false)).toBe(true)
    expect(device.audio.incomingEnabled).toBe(false)
    await t.audio.setInputDevice('mic-usb')
    await t.audio.setOutputDevice('spk-bt')
    expect([t.audio.selectedInputDevice(), t.audio.selectedOutputDevice(), t.audio.isOutputSelectionSupported()]).toEqual(['mic-usb', 'spk-bt', true])
    t.destroy()
    expect([t.audio.setIncomingSound(true), t.audio.selectedInputDevice(), t.audio.selectedOutputDevice(), t.audio.isOutputSelectionSupported()]).toEqual([false, null, null, false])
    await expect(t.audio.setInputDevice('x')).rejects.toThrow()
    await expect(t.audio.setOutputDevice('x')).rejects.toThrow()
    FakeDevice._audioContext = undefined
    FakeDevice._makeContext = null
    expect(t.audio.audioContextState()).toBe('unavailable')
    expect(t.audio.onAudioContextStateChange(() => {})).toBeTypeOf('function')
    await t.audio.resumeAudioContext()
  })
})

describe('review fixes (adapter)', () => {
  test('1: before any Device the shared AudioContext does not exist; resumeAudioContext() creates and resumes it synchronously', async () => {
    const sdk = fakeSdk()
    const t = await createVoiceEngineTransport({ log: silentLog, registry: new DisposalRegistry(), loadSdk: () => Promise.resolve(sdk), now: () => 0 })
    expect(FakeDevice.audioContext).toBeUndefined()
    expect(t.audio.audioContextState()).toBe('unavailable')
    expect(t.audio.onAudioContextStateChange(() => {})).toBeTypeOf('function')
    void t.audio.resumeAudioContext()
    // No await: the click created the context and resume() already ran.
    expect(FakeDevice.audioContext).toBeDefined()
    expect(t.audio.audioContextState()).toBe('running')
    expect(FakeDevice.instances).toHaveLength(0)
  })

  test('3 / 11: register() announces the new Device (deviceCreated) before it registers', async () => {
    const sdk = fakeSdk()
    const t = await createVoiceEngineTransport({ log: silentLog, registry: new DisposalRegistry(), loadSdk: () => Promise.resolve(sdk), now: () => 0 })
    const seen: string[] = []
    t.on((e) => seen.push(e.type))
    const p = t.register('jwt', { closeProtection: true, debugLog: false })
    expect(seen[0]).toBe('deviceCreated')
    expect(t.audio.audioContextState()).toBe('suspended')
    await p
    expect(seen).toEqual(['deviceCreated', 'registered'])
  })

  test('4: getUserMedia failure — disconnect BEFORE error 31401 (call.js 895-901) closes failed with microphone_unavailable', async () => {
    const call = new FakeEngineCall({ From: '+13475550100' }, new Map([['callId', 'call_m']]))
    const handle = EngineCallHandle.incoming(call)
    const p = pipeline(handle, startInboundCall({ callRef: 'c_00000000000000bb', from: '+13475550100', callId: 'call_m' }))
    p.command({ type: 'accept' })
    call._status = 'closed'
    call.emit('disconnect', call)
    call.emit('error', { code: 31401 })
    await tick()
    expect(p.model().closeReason).toBe('failed')
    expect(p.model().closeError).toEqual({ code: 'microphone_unavailable', retryable: false })
    expect(p.publicEvents().filter((e) => e === 'closed')).toHaveLength(1)
    expect(p.publicEvents()).toContain('error')
  })

  test('4: a plain disconnect with no error after it still closes as the remote end (one microtask later)', async () => {
    const call = new FakeEngineCall()
    const handle = EngineCallHandle.incoming(call)
    const seen: TransportCallEvent[] = []
    handle.on((e) => seen.push(e))
    call.emit('disconnect', call)
    expect(seen).toEqual([])
    await tick()
    expect(seen).toEqual([{ type: 'disconnected', cause: 'remote' }])
  })

  test('F11: ringback packets before the answer don\'t count as call audio; audio after it does, once', async () => {
    const call = new FakeEngineCall()
    call._status = 'connecting'
    const handle = EngineCallHandle.outgoing(Promise.resolve(call), '+13475550100')
    await tick()
    const seen: string[] = []
    handle.on((e) => seen.push(e.type))
    call.emit('ringing', true)
    call.emit('sample', { packetsReceived: 50, totals: { packetsReceived: 50 } }) // ringback, before accept
    expect(seen).toEqual(['ringing'])
    call.emit('accept', call)
    call.emit('sample', { packetsReceived: 0, totals: { packetsReceived: 50 } }) // cumulative > 0, but nothing this second
    expect(seen).toEqual(['ringing', 'accepted'])
    call.emit('sample', { packetsReceived: 48, totals: { packetsReceived: 98 } })
    call.emit('sample', { packetsReceived: 50, totals: { packetsReceived: 148 } })
    expect(seen).toEqual(['ringing', 'accepted', 'audioArrived'])
  })

  test('7: an ignored call\'s media is not "released" (that would play the SDK\'s disconnect sound)', () => {
    const call = new FakeEngineCall({ From: '+1' })
    const handle = EngineCallHandle.incoming(call)
    handle.ignore()
    handle.releaseMedia()
    expect(call._mediaHandler.closes).toBe(0)
  })

  test('8: no register() while the Device is registering or registered (2.18.3 throws InvalidStateError)', async () => {
    const { t, device } = await transport()
    expect(device.registerCalls).toBe(1)
    device.state = 'registering'
    await expect(t.register('jwt2', { closeProtection: true, debugLog: false })).resolves.toBeUndefined()
    // Registering: never register() (it would throw); the presence is sent again instead.
    expect(device.presenceSent).toEqual([true])
    device.state = 'registered'
    await t.register('jwt3', { closeProtection: true, debugLog: false })
    device.state = 'unregistered'
    await t.register('jwt4', { closeProtection: true, debugLog: false })
    expect(device.registerCalls).toBe(2)
    expect(device.presenceSent).toEqual([true])
  })

  test('F5: register() on a Device that is still registered updates its token and re-affirms; registering re-sends the presence and says nothing yet', async () => {
    const { t, device, events } = await transport()
    events.length = 0
    await t.register('jwt2', { closeProtection: true, debugLog: false })
    await tick()
    expect(events.map((e) => e.type)).toEqual(['registered'])
    expect(device.tokens.at(-1)).toBe('jwt2')
    expect(device.registerCalls).toBe(1)
    expect(FakeDevice.instances.filter((d) => !d.destroyed)).toHaveLength(1)
    device.state = 'registering'
    events.length = 0
    await t.register('jwt3', { closeProtection: true, debugLog: false })
    await tick()
    expect(events).toEqual([])
    expect(device.presenceSent).toEqual([true])
    expect(device.tokens.at(-1)).toBe('jwt3')
    // Its answer is the usual 'registered'.
    device.state = 'registered'
    device.emit('registered')
    expect(events.map((e) => e.type)).toEqual(['registered'])
    t.destroy()
  })

  test('re-check 0.2.1: resendPresence re-sends only for a registering Device, and never throws', async () => {
    const sent: boolean[] = []
    const ok = { state: 'registering', _sendPresence: (p: boolean) => { sent.push(p); return Promise.resolve() } }
    expect(resendPresence(ok)).toBe(true)
    expect(sent).toEqual([true])
    expect(resendPresence({ ...ok, state: 'registered' })).toBe(false)
    expect(resendPresence({ ...ok, state: 'unregistered' })).toBe(false)
    expect(resendPresence(null)).toBe(false)
    expect(resendPresence(undefined)).toBe(false)
    expect(resendPresence({ state: 'registering' })).toBe(false)
    expect(resendPresence({ state: 'registering', _sendPresence: () => { throw new Error('gone') } })).toBe(false)
    expect(resendPresence({ state: 'registering', _sendPresence: () => undefined })).toBe(true)
    // A rejected send is swallowed (no unhandled rejection).
    expect(resendPresence({ state: 'registering', _sendPresence: () => Promise.reject(new Error('no stream')) })).toBe(true)
    await tick()
    expect(sent).toEqual([true])
  })

  test('follow-up 1: unregister() leaves the shared ring only when registered, and never throws', async () => {
    const { t, device, events } = await transport()
    t.unregister()
    expect(device.unregisterCalls).toBe(1)
    expect(events.slice(-1)).toEqual([{ type: 'unregistered' }])
    t.unregister()
    expect(device.unregisterCalls).toBe(1)
    t.destroy()
    expect(() => t.unregister()).not.toThrow()
  })

  test('9: a Device error that names a call goes to that call, not to the device', async () => {
    const { device, events } = await transport()
    const call = new FakeEngineCall({ From: '+1' }, new Map([['callId', 'c']]))
    device.emit('incoming', call)
    const incoming = events.find((e) => e.type === 'incoming')
    if (incoming?.type !== 'incoming') throw new Error('no incoming')
    const seen: TransportCallEvent[] = []
    incoming.call.on((e) => seen.push(e))
    device.emit('error', { code: 31005 }, call)
    await tick()
    expect(seen).toEqual([{ type: 'error', code: 'connection_failed', closed: false }])
    expect(events.some((e) => e.type === 'deviceError')).toBe(false)
    const { t: t2, device: d2, events: e2 } = await transport()
    const out = new FakeEngineCall()
    out._status = 'connecting'
    d2.nextCall = Promise.resolve(out)
    const h = t2.connect({ attemptId: 'a', to: '+1' })
    await tick()
    const outSeen: TransportCallEvent[] = []
    h.on((e) => outSeen.push(e))
    d2.emit('error', { code: 31009 }, out)
    d2.emit('error', { code: 31009 }, new FakeEngineCall())
    await tick()
    expect(outSeen).toEqual([{ type: 'error', code: 'connection_failed', closed: false }])
    expect(e2.filter((e) => e.type === 'deviceError')).toHaveLength(1)
  })
})

describe('calls: SDK events through the adapter into the call machine', () => {
  const REF = 'c_00000000000000aa'
  const outbound = () => {
    const call = new FakeEngineCall()
    call._status = 'connecting'
    let resolve: (c: EngineCallLike) => void = () => {}
    const handle = EngineCallHandle.outgoing(new Promise((r) => { resolve = r }), '+13475550100')
    const start = startOutboundCall({ callRef: REF, to: '+13475550100', lineId: null, idempotencyKey: 'k' })
    const p = pipeline(handle, start)
    p.command({ type: 'prepared', attemptId: 'att_1', lineId: null, lineNumber: null, contactName: null, callRef: REF })
    resolve(call)
    return { call, handle, p }
  }

  test('each SDK event twice, and once after closed → one public event each, no duplicate effects', async () => {
    const { call, p } = outbound()
    await tick()
    call.emit('ringing', true)
    call.emit('ringing', true)
    call.emit('accept', call)
    call.emit('accept', call)
    call.emit('warning', 'high-jitter')
    call.emit('warning', 'high-jitter')
    call.emit('warning-cleared', 'high-jitter')
    call.emit('warning-cleared', 'high-jitter')
    call.emit('mute', true, call)
    call.emit('mute', true, call)
    call.emit('reconnecting', new Error('x'))
    call.emit('reconnecting', new Error('x'))
    // The reconnect lasted past its grace (the engine's timer; live test F7), so it is shown.
    p.command({ type: 'reconnectGrace', callRef: p.model().callRef })
    call.emit('reconnected')
    call.emit('reconnected')
    // 2.18.3's sample: packetsReceived = this second's delta, totals = cumulative (statsMonitor).
    call.emit('sample', { packetsReceived: 0, totals: { packetsReceived: 0 } })
    call.emit('sample', { packetsReceived: 5, totals: { packetsReceived: 5 } })
    call.emit('sample', { packetsReceived: 4, totals: { packetsReceived: 9 } })
    call.emit('error', { code: 31009 })
    await tick()
    call.emit('cancel')
    call.emit('reject')
    call.emit('disconnect', call)
    call.emit('disconnect', call)
    await tick()
    // after closed (the disconnect was delivered)
    for (const ev of ['ringing', 'accept', 'reconnecting', 'reconnected', 'cancel', 'reject', 'disconnect', 'transportClose']) call.emit(ev, call)
    call.emit('error', { code: 31005 })
    await tick()
    expect(p.publicEvents()).toEqual([
      'state', 'state', 'accepted', 'warning', 'warningCleared', 'mute', 'state', 'reconnecting', 'state', 'reconnected', 'error',
      'state', 'closed',
    ])
    const counts = new Map<string, number>()
    for (const e of p.effects) counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1)
    expect(counts.get('backend.end')).toBe(1)
    expect(counts.get('media.release')).toBe(1)
    expect(p.model().closeReason).toBe('completed')
  })

  test.each([
    [31486, 'busy'],
    [31480, 'no_answer'],
    [31603, 'no_answer'],
    [31005, 'no_answer'],
    [31000, 'no_answer'],
  ])('a HANGUP carrying %i on an unanswered outbound call closes as %s, not as an error', async (code, reason) => {
    const { call, p } = outbound()
    await tick()
    call.emit('ringing', false)
    call.emit('error', { code })
    call._status = 'closed'
    call.emit('disconnect', call)
    await tick()
    expect(p.model().closeReason).toBe(reason)
    expect(p.publicEvents()).not.toContain('error')
  })

  test('a HANGUP error on an answered call closes failed with the mapped code', async () => {
    const { call, p } = outbound()
    await tick()
    call.emit('accept', call)
    call.emit('error', { code: 53405 })
    call.emit('disconnect', call)
    await tick()
    expect(p.model().closeReason).toBe('failed')
    expect(p.model().closeError?.code).toBe('connection_failed')
  })

  test('an error with no disconnect after it: reported once the emit is over; an answered call goes on (B4)', async () => {
    const { call, p } = outbound()
    await tick()
    call.emit('accept', call)
    call._status = 'open'
    call.emit('error', { code: 31005 })
    expect(p.publicEvents()).not.toContain('error')
    await tick()
    expect(p.publicEvents().slice(-1)).toEqual(['error'])
    expect(p.model().status).toBe('open')
  })

  test('an error that left the call closed (no disconnect) ends it', async () => {
    const { call, p } = outbound()
    await tick()
    call._status = 'closed'
    call.emit('error', { code: 31402 })
    await tick()
    expect(p.model().closeError?.code).toBe('microphone_unavailable')
  })

  test('a newer error replaces a pending one; transportClose and #479 media release', async () => {
    const { call, handle, p } = outbound()
    await tick()
    call.emit('error', { code: 31005 })
    call.emit('error', { code: 31009 })
    await tick()
    expect(p.publicEvents().filter((e) => e === 'error')).toHaveLength(1)
    call._status = 'closed'
    call.emit('transportClose')
    expect(p.model().closeError?.code).toBeDefined()
    handle.releaseMedia()
    expect(call._mediaHandler.closes).toBe(1)
    expect(call._mediaReconnectBackoff.resets).toBe(1)
    handle.releaseMedia()
    expect(call._mediaHandler.closes).toBe(1)
    expect(call.listenerCount('accept')).toBe(0)
  })

  test('inbound: accept, mute echo, digits; commands are safe when the SDK throws', async () => {
    const call = new FakeEngineCall({ From: '+13475550100' }, new Map([['callId', 'call_9']]))
    const handle = EngineCallHandle.incoming(call)
    const p = pipeline(handle, startInboundCall({ callRef: REF, from: '+13475550100', callId: 'call_9' }))
    p.command({ type: 'accept' })
    handle.accept()
    call._status = 'open'
    call.emit('accept', call)
    handle.mute(true)
    handle.sendDigits('12')
    expect(call.calls).toEqual(['accept', 'mute:true', 'digits:12'])
    expect(p.publicEvents()).toContain('mute')
    const angry = Object.assign(new FakeEngineCall(), {
      accept() { throw new Error('x') }, ignore() { throw new Error('x') }, disconnect() { throw new Error('x') },
      mute() { throw new Error('x') }, sendDigits() { throw new Error('x') }, status() { throw new Error('x') },
    })
    const h2 = EngineCallHandle.incoming(angry)
    expect(() => { h2.accept(); h2.ignore(); h2.disconnect(); h2.mute(true); h2.sendDigits('1') }).not.toThrow()
    expect(h2.status()).toBe('closed')
    const thrower = h2.on(() => { throw new Error('listener') })
    angry.emit('ringing', false)
    thrower()
    call.emit('warning', 'NOT A NAME!')
    call.emit('warning-cleared', 'NOT A NAME!')
  })
})

describe('SDK codes stay in the adapter (moved from @ibubbl/dialer-protocol before 0.1.0)', () => {
  test('isCallOutcomeCode: busy / no-answer / generic hang-up codes on an unanswered outbound call only', () => {
    for (const code of [31486, 31480, 31603, 31005, 31000]) expect(isCallOutcomeCode(code, 'outbound', false), String(code)).toBe(true)
    expect(isCallOutcomeCode(31486, 'outbound', true)).toBe(false)
    expect(isCallOutcomeCode(31486, 'inbound', false)).toBe(false)
    expect(isCallOutcomeCode(31003, 'outbound', false)).toBe(false)
    expect(isCallOutcomeCode(undefined, 'outbound', false)).toBe(false)
  })

  test('classifyEngineError gives protocol closeReason only iBubbl-level facts, with the same reasons as before', () => {
    const out = (code: number | null, beforeEnd: boolean, opened = false) => closeReason({
      direction: 'outbound', opened, declined: false, localHangup: false, forced: null,
      error: { ...classifyEngineError(code, 'outbound', opened), beforeEnd },
    })
    expect(out(31486, false)).toEqual({ reason: 'busy' })
    expect(out(31480, true)).toEqual({ reason: 'no_answer' })
    expect(out(31603, true)).toEqual({ reason: 'no_answer' })
    expect(out(31005, true)).toEqual({ reason: 'no_answer' })
    expect(out(31000, true)).toEqual({ reason: 'no_answer' })
    expect(out(31005, false)).toEqual({ reason: 'failed', error: { code: 'connection_failed', retryable: true } })
    expect(out(31401, false)).toEqual({ reason: 'failed', error: { code: 'microphone_unavailable', retryable: false } })
    expect(out(31486, true, true)).toEqual({ reason: 'failed', error: { code: 'call_failed', retryable: true } })
    expect(out(null, true)).toEqual({ reason: 'failed', error: { code: 'unknown_error', retryable: false } })
    expect(classifyEngineError(31486, 'inbound', false)).toEqual({ cause: 'failed', code: 'call_failed' })
    expect(classifyEngineError(31402, 'outbound', false)).toEqual({ cause: 'failed', code: 'microphone_unavailable' })
  })

  test('the raw SDK code never leaves the adapter: debug logs carry the mapped code', async () => {
    const entries: LogEntry[] = []
    const log = createLog({ level: 'debug', logger: { error: (e) => entries.push(e), warn: (e) => entries.push(e), info: (e) => entries.push(e), debug: (e) => entries.push(e) } })
    const call = new FakeEngineCall({ From: '+13475550100' })
    const handle = EngineCallHandle.incoming(call, log)
    const seen: TransportCallEvent[] = []
    handle.on((e) => seen.push(e))
    call.emit('error', { code: 31009 })
    await tick()
    expect(entries).toEqual([{ event: 'transport.event', fields: { event: 'call-error', code: 'connection_failed' } }])
    expect(seen).toEqual([{ type: 'error', code: 'connection_failed', closed: false }])
    expect(JSON.stringify(seen)).not.toContain('31009')
    expect(JSON.stringify(entries)).not.toContain('31009')
  })
})

describe('the engine error table', () => {
  test('every input maps to exactly one code; unmapped → unknown_error', () => {
    const seen = new Set<number>()
    for (const row of ENGINE_ERROR_TABLE) {
      for (const c of row.codes) {
        expect(seen.has(c), String(c)).toBe(false)
        seen.add(c)
        expect(mapEngineError(c)).toBe(row.code ?? 'call_failed')
      }
    }
    expect(mapEngineError(31100)).toBe('call_failed')
    expect(mapEngineError(53400)).toBe('call_failed')
    expect(mapEngineError(20151)).toBe('unknown_error')
    expect(mapEngineError(undefined)).toBe('unknown_error')
    expect([...TOKEN_DEAD_CODES].sort()).toEqual([20101, 20104, 31201, 31204, 31205])
  })
})

describe('nothing from the voice SDK reaches a log or an error in its own words', () => {
  const capture = () => {
    const entries: LogEntry[] = []
    const log = createLog({ level: 'debug', logger: { error: (e) => entries.push(e), warn: (e) => entries.push(e), info: (e) => entries.push(e), debug: (e) => entries.push(e) } })
    return { log, entries }
  }
  const VENDOR = /twilio|31005|20101|31009/i

  test('a forwarded debugLog line is in the dialer\'s words, still scrubbed', async () => {
    const { sdk, events } = await transport(true)
    sdk.Logger.warn?.('[TwilioVoice][WSTransport]', 'connect to wss://voice-js.roaming.twilio.com/signal failed', { code: 31009 })
    const line = events.find((e) => e.type === 'log')
    if (line?.type !== 'log') throw new Error('no log')
    expect(line.line).not.toMatch(VENDOR)
    expect(line.line.startsWith('[voice][WSTransport] ')).toBe(true)
  })

  test('a forwarded line names the call id in the dialer\'s words, then the scrubber drops its value', async () => {
    const { sdk, events } = await transport(true)
    sdk.Logger.warn?.('[TwilioVoice][Call]', 'CallSid CA0123456789abcdef0123456789abcdef')
    const line = events.find((e) => e.type === 'log')
    if (line?.type !== 'log') throw new Error('no log')
    expect(line.line).toBe('[voice][Call] CallId [redacted]')
  })

  test('register() rejects with the mapped code, not the SDK\'s error', async () => {
    const sdk = fakeSdk()
    const { log } = capture()
    const t = await createVoiceEngineTransport({ log, registry: new DisposalRegistry(), loadSdk: () => Promise.resolve(sdk), now: () => 0 })
    const refusing = Object.assign(new Error('AccessTokenInvalid (20101): Invalid Access Token'), { name: 'TwilioError', code: 20101 })
    const original = Object.getOwnPropertyDescriptor(FakeDevice.prototype, 'register')
    if (!original) throw new Error('FakeDevice.register missing')
    FakeDevice.prototype.register = function () { return Promise.reject(refusing) }
    try {
      const err = await t.register('jwt1', { closeProtection: false, debugLog: false }).then(() => null, (e: unknown) => e)
      expect(err).toBeInstanceOf(Error)
      expect(String(err)).not.toMatch(VENDOR)
      expect((err as Error).message).toBe('voice registration failed: token_unavailable')
    } finally {
      Object.defineProperty(FakeDevice.prototype, 'register', original)
    }
  })

  test('a Device that can\'t be created (no WebRTC) rejects without the SDK\'s text', async () => {
    const sdk = fakeSdk()
    const t = await createVoiceEngineTransport({ log: silentLog, registry: new DisposalRegistry(), loadSdk: () => Promise.resolve({
      ...sdk,
      // Like 2.18.3's Device constructor without WebRTC (device.js: NotSupportedError, no code).
      Device: function NoWebRtcDevice() { throw new Error('twilio.js wasn\'t able to find WebRTC browser support.') } as unknown as EngineSdkLike['Device'],
    }), now: () => 0 })
    const err = await t.register('jwt1', { closeProtection: false, debugLog: false }).then(() => null, (e: unknown) => e)
    expect(String(err)).not.toMatch(VENDOR)
    expect((err as Error).message).toBe('voice registration failed: unknown_error')
  })

  test('unregister and updateToken failures log the mapped code, not the SDK\'s error', async () => {
    const sdk = fakeSdk()
    const { log, entries } = capture()
    const t = await createVoiceEngineTransport({ log, registry: new DisposalRegistry(), loadSdk: () => Promise.resolve(sdk), now: () => 0 })
    await t.register('jwt1', { closeProtection: false, debugLog: false })
    const device = FakeDevice.instances[0] as FakeDevice
    device.unregister = () => Promise.reject(Object.assign(new Error('ConnectionError (31005): Error sent from gateway in HANGUP'), { code: 31005 }))
    device.updateToken = () => { throw Object.assign(new Error('AccessTokenInvalid (20101): Invalid Access Token'), { code: 20101 }) }
    t.unregister()
    t.updateToken('jwt2')
    await tick()
    const warns = entries.filter((e) => e.event === 'transport.event')
    expect(warns.map((e) => e.fields)).toEqual([
      { event: 'update-token-failed', code: 'token_unavailable' },
      { event: 'unregister-failed', code: 'connection_failed' },
    ])
    expect(JSON.stringify(entries)).not.toMatch(VENDOR)
  })
})
