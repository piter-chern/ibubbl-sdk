// A fake voice transport + calls, behaving like the Twilio adapter does
// (disconnect() emits 'disconnected' synchronously; ignore() emits nothing;
// mute() echoes 'muted'). Optionally it installs its own pagehide handler
// AFTER the engine's, the way Twilio's Device does (#473), and rejects
// ringing calls there.

import type { AudioContextStateName, AudioRoutingPort } from '../../src/transport/audio-routing.js'
import type {
  TransportCallEvent, TransportCallStatus, TransportDeviceEvent, VoiceCallHandle, VoiceDeviceOptions, VoiceTransport,
} from '../../src/transport/voice-transport.js'
import type { FakeMediaDevices, FakeTrack } from './fake-media.js'
import type { FakeLifecycle, OrderLog } from './fake-platform.js'

/** Audio routing with a settable AudioContext state. */
export class FakeAudioRouting implements AudioRoutingPort {
  state: AudioContextStateName = 'suspended'
  /** Whether resume() works (inside a click it does). */
  resumable = true
  outputSupported = true
  input: string | null = 'default'
  output: string | null = 'default'
  ringtone = true
  readonly #listeners = new Set<(s: AudioContextStateName) => void>()

  setState(next: AudioContextStateName): void {
    this.state = next
    for (const l of [...this.#listeners]) l(next)
  }
  audioContextState(): AudioContextStateName { return this.state }
  onAudioContextStateChange(listener: (s: AudioContextStateName) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }
  resumeAudioContext(): Promise<void> {
    if (this.resumable && this.state !== 'running') this.setState('running')
    return Promise.resolve()
  }
  setIncomingSound(enabled: boolean): boolean {
    this.ringtone = enabled
    return true
  }
  isOutputSelectionSupported(): boolean { return this.outputSupported }
  setInputDevice(id: string): Promise<void> {
    this.input = id
    return Promise.resolve()
  }
  setOutputDevice(id: string): Promise<void> {
    this.output = id
    return Promise.resolve()
  }
  selectedInputDevice(): string | null { return this.input }
  selectedOutputDevice(): string | null { return this.output }
  listenerCount(): number { return this.#listeners.size }
}

/** A fake call. */
export class FakeCall implements VoiceCallHandle {
  readonly commands: string[] = []
  #status: TransportCallStatus
  readonly #listeners = new Set<(e: TransportCallEvent) => void>()
  track: FakeTrack | null = null

  constructor(
    readonly direction: 'inbound' | 'outbound',
    readonly remoteNumber: string,
    readonly callId: string | null,
    private readonly order: OrderLog,
    private readonly media: FakeMediaDevices,
  ) {
    this.#status = direction === 'inbound' ? 'pending' : 'connecting'
    if (direction === 'outbound') this.track = media.obtainTrack(`call ${remoteNumber}`)
  }

  status(): TransportCallStatus { return this.#status }

  emit(e: TransportCallEvent): void {
    if (e.type === 'accepted' || e.type === 'reconnected') this.#status = 'open'
    if (e.type === 'ringing') this.#status = 'ringing'
    if (e.type === 'reconnecting') this.#status = 'reconnecting'
    if (e.type === 'disconnected' || e.type === 'cancelled' || e.type === 'rejected') {
      this.#status = 'closed'
      this.track?.stop()
    }
    for (const l of [...this.#listeners]) l(e)
  }

  accept(): void {
    this.commands.push('accept')
    if (!this.track) this.track = this.media.obtainTrack(`call ${this.remoteNumber}`)
  }
  ignore(): void {
    this.commands.push('ignore')
    this.order.push('transport.ignore')
    if (this.#status === 'pending') this.#status = 'closed'
  }
  /** What Twilio's own pagehide destroy() does to a ringing call (#473). */
  reject(): void {
    this.order.push(`twilio.reject:${this.#status}`)
    if (this.#status !== 'pending') return
    this.emit({ type: 'rejected' })
  }
  disconnect(): void {
    this.commands.push('disconnect')
    this.order.push('transport.disconnect')
    if (this.#status === 'closed') return
    this.emit({ type: 'disconnected', cause: 'remote' })
  }
  mute(muted: boolean): void {
    this.commands.push(`mute:${muted}`)
    this.emit({ type: 'muted', muted })
  }
  sendDigits(digits: string): void { this.commands.push(`digits:${digits}`) }
  releaseMedia(): void {
    this.commands.push('releaseMedia')
    this.track?.stop()
  }
  on(listener: (e: TransportCallEvent) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }
  listenerCount(): number { return this.#listeners.size }
}

/** The fake transport. */
export class FakeVoiceTransport implements VoiceTransport {
  readonly audio = new FakeAudioRouting()
  readonly calls: FakeCall[] = []
  readonly tokens: string[] = []
  registered = false
  deviceAlive = false
  registerCalls = 0
  destroyCalls = 0
  /** Fail the next register() call. */
  failRegister = false
  /** Answer register() with 'registered' at once. */
  autoRegister = true
  lastOptions: VoiceDeviceOptions | null = null
  readonly #listeners = new Set<(e: TransportDeviceEvent) => void>()
  #devicePagehide: (() => void) | null = null

  constructor(
    private readonly order: OrderLog,
    private readonly media: FakeMediaDevices,
    private readonly lifecycle: FakeLifecycle | null = null,
  ) {}

  emit(e: TransportDeviceEvent): void {
    if (e.type === 'registered') this.registered = true
    if (e.type === 'unregistered') this.registered = false
    for (const l of [...this.#listeners]) l(e)
  }

  register(token: string, opts: VoiceDeviceOptions): Promise<void> {
    this.registerCalls += 1
    this.tokens.push(token)
    this.lastOptions = opts
    if (!this.deviceAlive) {
      this.deviceAlive = true
      this.order.push('device.created')
      // Like Twilio's Device constructor: its own pagehide → destroy() → reject() ringing calls.
      if (this.lifecycle) {
        this.#devicePagehide = this.lifecycle.onPageHide(() => {
          this.order.push('twilio.pagehide')
          for (const c of this.calls) c.reject()
        })
      }
    }
    if (this.failRegister) {
      this.failRegister = false
      return Promise.reject(new Error('register failed'))
    }
    if (this.autoRegister) queueMicrotask(() => this.emit({ type: 'registered' }))
    return Promise.resolve()
  }

  updateToken(token: string): void {
    this.tokens.push(token)
  }

  connect(params: { attemptId: string; to: string }): VoiceCallHandle {
    const call = new FakeCall('outbound', params.to, null, this.order, this.media)
    this.calls.push(call)
    return call
  }

  /** An inbound ring. */
  ring(from: string, callId: string | null): FakeCall {
    const call = new FakeCall('inbound', from, callId, this.order, this.media)
    this.calls.push(call)
    this.emit({ type: 'incoming', call })
    return call
  }

  destroy(): void {
    this.destroyCalls += 1
    this.deviceAlive = false
    this.registered = false
    this.#devicePagehide?.()
    this.#devicePagehide = null
    for (const c of this.calls) if (c.status() !== 'closed') c.disconnect()
  }

  on(listener: (e: TransportDeviceEvent) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  listenerCount(): number { return this.#listeners.size }
  lastCall(): FakeCall {
    const c = this.calls[this.calls.length - 1]
    if (!c) throw new Error('no call yet')
    return c
  }
}
