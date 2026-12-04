// The public Dialer: validates input and forwards one command to the engine
// per method. It reads the engine's snapshot; the only things it keeps are
// its listeners and one Call object per call (so the app always gets the
// same object for the same call).

import { normalizeDialInput } from '@ibubbl/dialer-protocol'
import type { CallAllowance, DialerLine } from '@ibubbl/dialer-protocol'
import { createEngine, DEFAULT_API_BASE_URL } from '../create.js'
import type { CreateEngineOptions } from '../create.js'
import type { Engine, EngineEvent, LinePreview } from '../engine/engine.js'
import type { DialerSnapshot, LiveCall } from '../engine/snapshot-store.js'
import type { AudioDevices } from '../media/devices.js'
import type { DialerStatus } from '../state/dialer-machine.js'
import { Call } from './call.js'
import { DialerError, toDialerError } from './errors.js'
import { TypedEmitter } from './events.js'
import { resolveOptions } from './options.js'
import type { DialerWarningName } from './warnings.js'
import type { DialerOptions } from './options.js'

/** The `limitReached` payload: a calling limit is reached. */
export type LimitReachedInfo = {
  /** The limits as the backend last reported them (null when it couldn't read them). */
  readonly allowance: CallAllowance | null
  /** The refusal that hit the limit (a CallLimitReachedError, with `limit`, `retryAt`, `retryInS`), or null when only the allowance says the limit is reached. */
  readonly error: DialerError | null
}

/** The `audio` payload. */
export type AudioInfo = {
  /** The browser lets the SDK play audio now (its AudioContext is `running`). False: the ringtone is silent; offer `enableAudio()` from a click. */
  readonly playable: boolean
}

/** The `tokenRefreshFailed` payload: one failed attempt; the SDK retries by itself. */
export type TokenRefreshFailedInfo = {
  /** Why it failed (`token_unavailable`, `rate_limited`, `connection_failed`, …). */
  readonly error: DialerError
  /** When the next attempt runs, in ms (null when none is scheduled). */
  readonly retryInMs: number | null
}

/** Dialer events and their listener arguments. */
export type DialerEvents = {
  /** Calls can be placed and received. */
  ready: []
  /** An inbound call rings here. */
  incoming: [call: Call]
  /** The calling limits changed. */
  allowance: [allowance: CallAllowance]
  /** A calling limit is reached (calls are refused until it frees up). */
  limitReached: [info: LimitReachedInfo]
  /** Whether the browser lets the SDK play audio changed (or was first read). */
  audio: [info: AudioInfo]
  /** The same user's live calls changed (this tab's own answered call included, `ownedHere: true`). */
  liveCalls: [calls: readonly LiveCall[]]
  /**
   * A dialer warning started; every name, its meaning and a suggested UI are in `DIALER_WARNINGS`:
   * `registration_lost`, `offline`, `audio_blocked`, `session_mismatch`, `input_device_lost`,
   * `output_device_lost`, `destroy_while_ringing` (destroy() ran while a call rang; this page can no
   * longer answer it).
   *
   * `audio_blocked` fires at `ready` and at each `incoming` while the browser won't play audio: the
   * ringtone is silent (calls still work, and answered audio still plays). It happens when `start()`
   * ran before the voice engine loaded, or in a browser that needs a fresh click (Safari). Show an
   * "Enable sound" button whose click calls `enableAudio()`.
   */
  warning: [warning: DialerWarningName | (string & {})]
  /** A dialer warning ended. */
  warningCleared: [warning: DialerWarningName | (string & {})]
  /** A token refresh failed; the SDK retries by itself. */
  tokenRefreshFailed: [info: TokenRefreshFailedInfo]
  /** Something went wrong (a fatal one also moves the dialer to `stopped`). */
  error: [error: DialerError]
  /** destroy() finished. */
  destroyed: []
}

/** Options for `dialer.call()`. */
export type CallOptions = {
  /** The line to call from; when left out, the conversation's line (or your default line). */
  readonly lineId?: string
  /** Retrying with the same key never places a second call. Generated when left out. */
  readonly idempotencyKey?: string
}

/** The "Calling from" preview for a number. */
export type ConversationLine = LinePreview

/** The internal test seam (stripped from the published types). */
type Internal = { readonly _testing?: Pick<CreateEngineOptions, 'platform' | 'transport' | 'registry'> }

/**
 * Makes and takes calls on your iBubbl lines.
 *
 * One active call at a time per Dialer. Create it once per page; call
 * `start()` from a click.
 */
export class Dialer {
  readonly #engine: Engine
  readonly #emitter: TypedEmitter<DialerEvents>
  readonly #calls = new Map<string, Call>()

  /** A dialer; nothing connects until `start()`. */
  constructor(options: DialerOptions) {
    const o = resolveOptions(options, DEFAULT_API_BASE_URL)
    const testing = (options as DialerOptions & Internal)._testing
    this.#engine = createEngine({
      tokenProvider: o.tokenProvider,
      apiBaseUrl: o.apiBaseUrl,
      logger: o.logger,
      logLevel: o.logLevel,
      storage: o.storage,
      engine: { playIncomingRingtone: o.playIncomingRingtone, debugLog: o.debugLog, protectRinging: o.protectRinging, closeProtection: o.closeProtection },
      platform: testing?.platform,
      transport: testing?.transport,
      registry: testing?.registry,
    })
    this.#emitter = new TypedEmitter<DialerEvents>(this.#engine.log)
    this.#engine.onEvent((e) => this.#deliver(e))
  }

  /**
   * Starts the dialer: asks for the microphone, unlocks audio, fetches a
   * token through your tokenProvider and registers for incoming calls.
   * Call it from a click (the browser only allows audio after one).
   * Resolves when the dialer is ready.
   *
   * Audio can only be unlocked inside the click if the voice engine has
   * already loaded (it starts loading at `new Dialer()`). If `start()` runs
   * before that, for example from a click right after the page loads, the
   * unlock happens a moment later, outside the click, and some browsers
   * (Safari) keep the ringtone silent. The dialer then fires the
   * `audio_blocked` warning at `ready`: show an "Enable sound" button that
   * calls `enableAudio()`.
   *
   * @example
   * startButton.onclick = async () => {
   *   await dialer.start()
   * }
   * dialer.on('warning', (w) => {
   *   if (w === 'audio_blocked') enableSoundButton.hidden = false // its onclick: () => dialer.enableAudio()
   * })
   */
  async start(): Promise<void> {
    try {
      await this.#engine.start()
    } catch (err) {
      throw toDialerError(err)
    }
  }

  /**
   * Places a call. Resolves with the Call once iBubbl prepared it (state
   * `connecting`); rejects with a DialerError (`line_not_allowed`,
   * `number_suppressed`, CallLimitReachedError, …) when it refused.
   *
   * @example
   * const call = await dialer.call('+13475550100') // iBubbl picks the conversation's line
   * call.on('accepted', () => console.log('answered'))
   */
  async call(to: string, options: CallOptions = {}): Promise<Call> {
    const number = normalizeDialInput(to)
    if (!number) throw new DialerError('invalid_number', 'That is not a phone number iBubbl can call.')
    const o = options as Partial<CallOptions>
    if (o.lineId !== undefined && (typeof o.lineId !== 'string' || !o.lineId)) throw new DialerError('line_not_allowed', 'lineId must be one of dialer.lines.')
    if (o.idempotencyKey !== undefined && (typeof o.idempotencyKey !== 'string' || o.idempotencyKey.length < 1 || o.idempotencyKey.length > 200)) {
      throw new DialerError('invalid_state', 'idempotencyKey must be a string of 1–200 characters.')
    }
    let ref: string
    try {
      ref = await this.#engine.call(number, { lineId: o.lineId ?? null, idempotencyKey: o.idempotencyKey ?? null })
    } catch (err) {
      throw toDialerError(err)
    }
    return this.#callFor(ref) as Call
  }

  /** The lines this session may call from. */
  get lines(): readonly DialerLine[] {
    return this.#engine.getSnapshot().lines
  }

  /** Which line a call to `to` would use, and why (writes nothing). Show it as "Calling from". */
  async conversationLineFor(to: string): Promise<ConversationLine> {
    const number = normalizeDialInput(to)
    if (!number) throw new DialerError('invalid_number', 'That is not a phone number iBubbl can call.')
    try {
      return await this.#engine.conversationLineFor(number)
    } catch (err) {
      throw toDialerError(err)
    }
  }

  /**
   * Lets the browser play the ringtone. Call it from a click when
   * `audioPlayable` is false (the `audio_blocked` warning says so).
   * Resolves with the new `audioPlayable`.
   *
   * @example
   * dialer.on('warning', (w) => {
   *   if (w === 'audio_blocked') enableSoundButton.hidden = false
   * })
   * enableSoundButton.onclick = () => dialer.enableAudio()
   */
  enableAudio(): Promise<boolean> {
    return this.#engine.enableAudio()
  }

  /** The active call (placed, or answered here), if any. */
  get activeCall(): Call | null {
    const a = this.#engine.getSnapshot().activeCall
    return a ? this.#callFor(a.ref) : null
  }

  /** Inbound calls ringing here. */
  get incomingCalls(): readonly Call[] {
    return this.#engine.getSnapshot().incomingCalls.map((c) => this.#callFor(c.ref) as Call)
  }

  /** The dialer's state. */
  get status(): DialerStatus {
    return this.#engine.getSnapshot().status
  }

  /** Calls can be placed and received. */
  get isReady(): boolean {
    return this.#engine.getSnapshot().isReady
  }

  /** The calling limits, when known. The `at_once` limits count outbound calls in progress and answered incoming calls (a ringing call doesn't count); every other limit counts outbound calls only. */
  get allowance(): CallAllowance | null {
    return this.#engine.getSnapshot().allowance
  }

  /** The browser lets the SDK play audio (the ringtone is audible). */
  get audioPlayable(): boolean {
    return this.#engine.getSnapshot().audioPlayable
  }

  /** The dialer session id (pass it to your tokenProvider's server). */
  get sessionId(): string | null {
    return this.#engine.getSnapshot().sessionId
  }

  /** The same user's answered live calls: this tab's own (`ownedHere: true`, at once) and other tabs' (`ownedHere: false`, from a 30 s poll). */
  get liveCalls(): readonly LiveCall[] {
    return this.#engine.getSnapshot().liveCalls
  }

  /** Ends a live call by id: this session's own call, inbound or outbound. CallOwnedElsewhereError when another tab or app of the same user (`external_user_id`) owns it; `call_not_found` when the call is over, belongs to another user, or this session can't see it. */
  async endLiveCall(callId: string): Promise<void> {
    if (typeof callId !== 'string' || !callId) throw new DialerError('invalid_state', 'endLiveCall() takes a call id.')
    try {
      await this.#engine.endLiveCall(callId)
    } catch (err) {
      throw toDialerError(err)
    }
  }

  /** The microphones and speakers, and which are selected. */
  devices(): Promise<AudioDevices> {
    return this.#engine.devices()
  }

  /** Uses this microphone (a deviceId from devices(), or 'default'). */
  async setInputDevice(deviceId: string): Promise<void> {
    try {
      await this.#engine.setInputDevice(deviceId)
    } catch (err) {
      throw toDialerError(err)
    }
  }

  /** Plays calls on this speaker (not every browser can: see devices().outputSelectionSupported). */
  async setOutputDevice(deviceId: string): Promise<void> {
    try {
      await this.#engine.setOutputDevice(deviceId)
    } catch (err) {
      throw toDialerError(err)
    }
  }

  /** The whole state in one object: the same object until something changes (safe for useSyncExternalStore). */
  getSnapshot(): DialerSnapshot {
    return this.#engine.getSnapshot()
  }

  /** Calls `listener` after every snapshot change; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void {
    return this.#engine.subscribe(listener)
  }

  /** After a `registration_lost` warning: registers again. */
  async reconnect(): Promise<void> {
    try {
      await this.#engine.reconnect()
    } catch (err) {
      throw toDialerError(err)
    }
  }

  /** Ends every call, releases the token and the microphone, removes every listener. Calling it while a call rings drops that call from this page (warning `destroy_while_ringing`); other tabs and the iBubbl dashboard keep ringing. Create the Dialer once, at the app root. */
  async destroy(): Promise<void> {
    await this.#engine.destroy()
    this.#calls.clear()
  }

  /** Adds a listener; returns a function that removes it. */
  on<K extends keyof DialerEvents>(event: K, listener: (...args: DialerEvents[K]) => void): () => void {
    return this.#emitter.on(event, listener)
  }

  /** Adds a listener that runs once. */
  once<K extends keyof DialerEvents>(event: K, listener: (...args: DialerEvents[K]) => void): () => void {
    return this.#emitter.once(event, listener)
  }

  /** Removes a listener. */
  off<K extends keyof DialerEvents>(event: K, listener: (...args: DialerEvents[K]) => void): void {
    this.#emitter.off(event, listener)
  }

  #callFor(ref: string): Call | null {
    const hit = this.#calls.get(ref)
    if (hit) return hit
    const snap = this.#engine.callSnapshot(ref)
    if (!snap) return null
    const call = new Call(this.#engine, ref, snap)
    this.#calls.set(ref, call)
    return call
  }

  #deliver(e: EngineEvent) {
    if (e.target === 'call') {
      const call = this.#callFor(e.callRef)
      call?._deliver(e.event, e.durationS, e.error)
      if (e.event.name === 'closed') this.#calls.delete(e.callRef)
      return
    }
    const ev = e.event
    switch (ev.name) {
      case 'ready': this.#emitter.emit('ready'); return
      case 'incoming': {
        const call = this.#callFor(ev.callRef)
        if (call) this.#emitter.emit('incoming', call)
        return
      }
      case 'allowance': this.#emitter.emit('allowance', ev.allowance); return
      case 'limitReached': this.#emitter.emit('limitReached', { allowance: ev.allowance, error: ev.error ? toDialerError(ev.error) : null }); return
      case 'audio': this.#emitter.emit('audio', { playable: ev.playable }); return
      case 'liveCalls': this.#emitter.emit('liveCalls', ev.calls); return
      case 'warning': this.#emitter.emit('warning', ev.warning); return
      case 'warningCleared': this.#emitter.emit('warningCleared', ev.warning); return
      case 'tokenRefreshFailed': this.#emitter.emit('tokenRefreshFailed', { error: new DialerError(ev.error.code, ev.error.code), retryInMs: ev.retryInMs }); return
      case 'error': this.#emitter.emit('error', new DialerError(ev.error.code, ev.error.code)); return
      case 'destroyed': this.#emitter.emit('destroyed'); this.#emitter.clear(); return
    }
  }
}
