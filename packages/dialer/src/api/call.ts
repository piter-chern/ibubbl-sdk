// The public Call: a thin view over the engine's snapshot of one call, plus
// its commands. It holds no call state of its own (it reads the snapshot;
// it remembers only the last one, so a long-closed call still answers).

import type { CallDirection, CallState, CloseReason, DialerErrorCode } from '@ibubbl/dialer-protocol'
import type { Engine, EngineErrorData } from '../engine/engine.js'
import type { CallSnapshot } from '../engine/snapshot-store.js'
import type { CallPublicEvent } from '../state/effects.js'
import { DialerError, toDialerError } from './errors.js'
import { TypedEmitter } from './events.js'
import type { CallWarningName } from './warnings.js'

/** How a call ended. */
export type CallClosedInfo = {
  /** The one close reason. `busy`: the callee was busy, or the call was refused as busy before it rang (e.g. a concurrent-call cap); the SDK can't tell these apart, and iBubbl's call record may then say `failed`. */
  readonly reason: CloseReason
  /** For `failed`: why. */
  readonly error: DialerError | null
  /** Seconds the call was answered, or null when it never was. */
  readonly durationS: number | null
}

/** Call events and their listener arguments. */
export type CallEvents = {
  /** The public state changed. */
  state: [state: CallState, previous: CallState | null]
  /** The call was answered (ringing → open). */
  accepted: []
  /** Media or signalling dropped; the call is recovering. */
  reconnecting: []
  /** Recovered (reconnecting → open). */
  reconnected: []
  /** The call is over: exactly once, with one reason. */
  closed: [info: CallClosedInfo]
  /** Mute changed. */
  mute: [muted: boolean]
  /** A quality or device warning started; every name, its meaning and a suggested UI are in `CALL_WARNINGS`. */
  warning: [warning: CallWarningName | (string & {})]
  /** A warning ended. */
  warningCleared: [warning: CallWarningName | (string & {})]
  /** Something went wrong; an error alone never ends an answered call. */
  error: [error: DialerError]
}

const DIGITS = /^[0-9*#wW]{1,32}$/

/** A call error as a public error: the backend's refusal when there is one (the same sentence, class and
 *  detail as the rejection of `dialer.call()`), else the code alone. */
const publicError = (code: DialerErrorCode, backendError: EngineErrorData | null): DialerError =>
  backendError && backendError.code === code ? toDialerError(backendError) : new DialerError(code, code)

/** One call, inbound or outbound. Get it from `dialer.call()`, the `incoming` event or `dialer.activeCall`. */
export class Call {
  readonly #engine: Engine
  readonly #ref: string
  readonly #emitter: TypedEmitter<CallEvents>
  #last: CallSnapshot

  /**
   * Created by the Dialer, never by the app.
   *
   * @internal
   */
  constructor(engine: Engine, ref: string, initial: CallSnapshot) {
    this.#engine = engine
    this.#ref = ref
    this.#last = initial
    this.#emitter = new TypedEmitter<CallEvents>(engine.log)
  }

  get #snap(): CallSnapshot {
    const s = this.#engine.callSnapshot(this.#ref)
    if (s) this.#last = s
    return this.#last
  }

  /** The backend's calls.id (the same id as /v1/calls, call.* webhooks and the event feed). Inbound: known at `incoming`. Outbound: filled by `open` at the latest (usually at `ringing`); a snapshot change announces it. */
  get id(): string | null {
    return this.#snap.id
  }

  /** inbound or outbound. */
  get direction(): CallDirection {
    return this.#snap.direction
  }

  /** The other party's number (E.164). */
  get remoteNumber(): string {
    return this.#snap.remoteNumber
  }

  /** The contact's name when iBubbl knows it (inbound: filled a moment after `incoming`). */
  get contactName(): string | null {
    return this.#snap.contactName
  }

  /** The iBubbl line the call is on (inbound: filled a moment after `incoming`). */
  get lineId(): string | null {
    return this.#snap.lineId
  }

  /** The line's number. */
  get lineNumber(): string | null {
    return this.#snap.lineNumber
  }

  /** connecting, ringing, open, reconnecting or closed. */
  get state(): CallState {
    return this.#snap.state
  }

  /** Why it closed (null until closed). */
  get closeReason(): CloseReason | null {
    return this.#snap.closeReason
  }

  /** True: this dialer owns the call (see `dialer.liveCalls` for calls elsewhere). */
  get ownedHere(): boolean {
    return this.#snap.ownedHere
  }

  /** Whether the microphone is muted. */
  get muted(): boolean {
    return this.#snap.muted
  }

  /** Warnings raised and not yet cleared. */
  get warnings(): readonly string[] {
    return this.#snap.warnings
  }

  /** This call's snapshot (the same object until something changes). */
  getSnapshot(): CallSnapshot {
    return this.#snap
  }

  /**
   * Answers an incoming call. Audio plays without a click (remote audio is
   * allowed once the microphone is captured), so this never throws
   * AudioBlockedError.
   *
   * @example
   * dialer.on('incoming', (call) => {
   *   answerButton.onclick = () => call.accept()
   * })
   */
  accept(): void {
    this.#command({ type: 'accept' })
  }

  /** Stops an incoming call ringing here only; it keeps ringing everywhere else. */
  ignore(): void {
    this.#command({ type: 'ignore' })
  }

  /**
   * Hangs up (or, while ringing in, declines here). Safe to call twice: the
   * second call does nothing.
   *
   * @example
   * hangUpButton.onclick = () => call.hangup()
   * call.on('closed', ({ reason }) => console.log('ended:', reason))
   */
  hangup(): void {
    this.#command({ type: 'hangup' })
  }

  /**
   * Mutes (true, the default) or unmutes the microphone. Only while the call is open.
   *
   * @example
   * muteButton.onclick = () => call.mute(!call.muted)
   * call.on('mute', (muted) => { muteButton.textContent = muted ? 'Unmute' : 'Mute' })
   */
  mute(muted = true): void {
    if (typeof muted !== 'boolean') throw new DialerError('invalid_state', 'mute() takes a boolean.')
    this.#command({ type: 'mute', muted })
  }

  /** Sends DTMF digits (0-9, *, #, w for a pause). Only while the call is open. */
  sendDigits(digits: string): void {
    if (typeof digits !== 'string' || !DIGITS.test(digits)) throw new DialerError('request_refused', 'sendDigits() takes 1–32 of 0-9 * # w.')
    this.#command({ type: 'sendDigits', digits })
  }

  /** Adds a listener; returns a function that removes it. */
  on<K extends keyof CallEvents>(event: K, listener: (...args: CallEvents[K]) => void): () => void {
    return this.#emitter.on(event, listener)
  }

  /** Adds a listener that runs once. */
  once<K extends keyof CallEvents>(event: K, listener: (...args: CallEvents[K]) => void): () => void {
    return this.#emitter.once(event, listener)
  }

  /** Removes a listener. */
  off<K extends keyof CallEvents>(event: K, listener: (...args: CallEvents[K]) => void): void {
    this.#emitter.off(event, listener)
  }

  #command(command: Parameters<Engine['command']>[1]) {
    try {
      this.#engine.command(this.#ref, command)
    } catch (err) {
      throw toDialerError(err)
    }
  }

  /**
   * Delivers one engine event to this call's listeners.
   *
   * @internal
   */
  _deliver(event: CallPublicEvent, durationS: number | null, backendError: EngineErrorData | null = null): void {
    this.#last = this.#engine.callSnapshot(this.#ref) ?? this.#last
    switch (event.name) {
      case 'state': this.#emitter.emit('state', event.state, event.previous); return
      case 'accepted': this.#emitter.emit('accepted'); return
      case 'reconnecting': this.#emitter.emit('reconnecting'); return
      case 'reconnected': this.#emitter.emit('reconnected'); return
      case 'closed':
        this.#emitter.emit('closed', { reason: event.reason, error: event.error ? publicError(event.error.code, backendError) : null, durationS })
        return
      case 'mute': this.#emitter.emit('mute', event.muted); return
      case 'warning': this.#emitter.emit('warning', event.warning); return
      case 'warningCleared': this.#emitter.emit('warningCleared', event.warning); return
      case 'error': this.#emitter.emit('error', publicError(event.error.code, backendError)); return
    }
  }
}
