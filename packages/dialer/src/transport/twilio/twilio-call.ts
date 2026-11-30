// A Twilio Call as an iBubbl VoiceCallHandle. Twilio's events are passed on
// one for one (duplicates included: the call state machine absorbs them),
// with two translations:
//   - a HANGUP that carries an error emits 'error' and then 'disconnect' in
//     the same task (call.js _onHangup). On an unanswered outbound call a
//     busy / no-answer / generic hangup code there is a close reason, not an
//     error: the disconnect says cause busy / no_answer. Any other error in
//     that order becomes the disconnect's cause 'failed' with its code.
//   - a getUserMedia failure goes the other way: _disconnect() first (the
//     PeerConnection's onclose emits 'disconnect' synchronously), then 'error'
//     31401/31402 (call.js accept → getUserMedia catch). So a disconnect waits
//     one microtask: an error in the same task becomes its cause.
//   - an error NOT followed by a disconnect in the same task is reported once
//     the emit is over, with `closed` = whether Twilio closed the call
//     (afterCallError: 'end' vs give-up vs an answered call that goes on).
//   - an ignored call's media is never "released": closing its media handler
//     would play Twilio's disconnect sound (call.js mediaHandler.onclose).
// Twilio codes become protocol codes here; nothing Twilio leaves this file.

import { warningName } from '@ibubbl/dialer-protocol'
import type { DialerErrorCode } from '@ibubbl/dialer-protocol'
import type { DisconnectCause, TransportCallEvent, TransportCallStatus, VoiceCallHandle } from '../voice-transport.js'
import type { Log } from '../../log/logger.js'
import { isCallOutcomeCode, mapTwilioError } from './twilio-errors.js'
import { releaseSilentlyClosedCall } from './twilio-internals.js'

type Listener = (...args: unknown[]) => void

/** The slice of a Twilio Call the adapter uses (the real SDK's Call fits it). */
export type TwilioCallLike = {
  on(event: string, listener: Listener): unknown
  removeListener(event: string, listener: Listener): unknown
  accept(): void
  ignore(): void
  disconnect(): void
  mute(shouldMute?: boolean): void
  sendDigits(digits: string): void
  status(): string
  readonly parameters?: Readonly<Record<string, string | undefined>> | null
  readonly customParameters?: { get(key: string): string | undefined } | null
}

/** The slice of a Twilio AudioHelper the adapter uses. */
export type TwilioAudioHelperLike = {
  incoming(enable?: boolean): boolean
  readonly isOutputSelectionSupported: boolean
  setInputDevice(deviceId: string): Promise<void>
  readonly inputDevice?: { deviceId: string } | null
  readonly speakerDevices: { set(deviceIdOrIds: string | string[]): Promise<void>; get(): Set<{ deviceId: string }> }
}

/** The slice of a Twilio Device the adapter uses. */
export type TwilioDeviceLike = {
  on(event: string, listener: Listener): unknown
  removeListener(event: string, listener: Listener): unknown
  register(): Promise<void>
  unregister(): Promise<void>
  updateToken(token: string): void
  connect(options: { params: Record<string, string> }): Promise<TwilioCallLike>
  destroy(): void
  readonly state: string
  readonly audio: TwilioAudioHelperLike | null
}

/** The slice of the SDK module the adapter uses. */
export type TwilioSdkLike = {
  Device: (new (token: string, options: Record<string, unknown>) => TwilioDeviceLike) & {
    readonly audioContext?: AudioContextLike | undefined
    /** Private in 2.18.3 (tripwire): creates the shared AudioContext if needed. */
    readonly _getOrCreateAudioContext?: (() => AudioContextLike | undefined) | undefined
    readonly version?: string
  }
  Logger?: unknown
}

/** The slice of an AudioContext the routing uses. */
export type AudioContextLike = {
  readonly state: string
  resume(): Promise<void>
  addEventListener(type: 'statechange', listener: () => void): void
  removeEventListener(type: 'statechange', listener: () => void): void
}

const STATUS: Readonly<Record<string, TransportCallStatus>> = {
  pending: 'pending', connecting: 'connecting', ringing: 'ringing', open: 'open', reconnecting: 'reconnecting', closed: 'closed',
}

/** The backend's calls.id (its <Parameter name="callId">), or null. Never throws. */
export function readCallId(call: TwilioCallLike): string | null {
  try {
    const v = call.customParameters?.get('callId')
    return typeof v === 'string' && v ? v : null
  } catch {
    return null
  }
}

/** A voice SDK error's numeric code, or null. */
export const codeOf = (err: unknown): number | null => {
  const c = (err as { code?: unknown } | null)?.code
  return typeof c === 'number' ? c : null
}

/** One Twilio call behind the VoiceCallHandle interface. */
export class TwilioCallHandle implements VoiceCallHandle {
  readonly direction: 'inbound' | 'outbound'
  readonly remoteNumber: string
  readonly callId: string | null
  #call: TwilioCallLike | null = null
  readonly #listeners = new Set<(event: TransportCallEvent) => void>()
  readonly #detach: (() => void)[] = []
  #opened = false
  #ended = false
  #pendingError: { code: number | null } | null = null
  #wantDisconnect = false
  #audioSeen = false
  #ignored = false
  /** A disconnect waiting one microtask for a same-task error (the getUserMedia order). */
  #pendingDisconnect: { cause: DisconnectCause; code?: DialerErrorCode } | null = null

  readonly #log: Log | null

  constructor(direction: 'inbound' | 'outbound', remoteNumber: string, callId: string | null, log: Log | null = null) {
    this.direction = direction
    this.remoteNumber = remoteNumber
    this.callId = callId
    this.#log = log
  }

  /** An inbound Twilio call. */
  static incoming(call: TwilioCallLike, log: Log | null = null): TwilioCallHandle {
    const callId = readCallId(call)
    const from = call.parameters?.['From'] ?? ''
    const handle = new TwilioCallHandle('inbound', from, callId, log)
    handle.#attach(call)
    return handle
  }

  /** An outbound call that Twilio is still creating. */
  static outgoing(pending: Promise<TwilioCallLike>, to: string, log: Log | null = null): TwilioCallHandle {
    const handle = new TwilioCallHandle('outbound', to, null, log)
    pending.then((call) => {
      handle.#attach(call)
      if (handle.#wantDisconnect) call.disconnect()
    }, (err: unknown) => {
      handle.#ended = true
      handle.#emit({ type: 'error', code: mapTwilioError(codeOf(err)), closed: true })
    })
    return handle
  }

  #emit(event: TransportCallEvent) {
    for (const l of [...this.#listeners]) {
      try {
        l(event)
      } catch {
        // never throw inside Twilio's emit
      }
    }
  }

  #attach(call: TwilioCallLike) {
    this.#call = call
    const on = (event: string, fn: Listener) => {
      // While a disconnect waits its microtask, Twilio has closed the call: anything but its
      // error (the getUserMedia order) is stale and dropped here, before the machine sees it.
      const guarded: Listener = (...args) => {
        if (this.#pendingDisconnect && event !== 'error' && event !== 'disconnect') return
        fn(...args)
      }
      call.on(event, guarded)
      this.#detach.push(() => call.removeListener(event, guarded))
    }
    on('ringing', (early) => this.#emit({ type: 'ringing', earlyMedia: early === true }))
    on('accept', () => {
      this.#opened = true
      this.#emit({ type: 'accepted' })
    })
    on('reconnecting', () => this.#emit({ type: 'reconnecting' }))
    on('reconnected', () => this.#emit({ type: 'reconnected' }))
    on('cancel', () => this.#emit({ type: 'cancelled' }))
    on('reject', () => this.#emit({ type: 'rejected' }))
    on('transportClose', () => this.#emit({ type: 'transportClosed' }))
    on('mute', (muted) => this.#emit({ type: 'muted', muted: muted === true }))
    on('warning', (name) => {
      const n = warningName(name)
      if (n) this.#emit({ type: 'warning', name: n })
    })
    on('warning-cleared', (name) => {
      const n = warningName(name)
      if (n) this.#emit({ type: 'warningCleared', name: n })
    })
    on('sample', (sample) => {
      // Only audio after the answer counts (F11): an outbound call's ringback already brings packets
      // while ringing, and a one-shot "arrived" then was dropped by the call machine (not open yet),
      // so no_audio fired 10 s into every outbound call. `packetsReceived` is the per-second delta
      // (statsMonitor), so this means "audio is flowing now", not "some arrived once".
      if (this.#audioSeen || !this.#opened) return
      const received = (sample as { packetsReceived?: unknown } | null)?.packetsReceived
      if (typeof received === 'number' && received > 0) {
        this.#audioSeen = true
        this.#emit({ type: 'audioArrived' })
      }
    })
    on('error', (err) => this.#onError(codeOf(err)))
    on('disconnect', () => this.#onDisconnect())
  }

  /** A Twilio error on this call (from the call itself, or call-scoped from the Device). */
  #onError(code: number | null): void {
    // The raw Twilio code never leaves the adapter: logs and events see the mapped protocol code.
    this.#log?.debug('transport.event', { event: 'call-error', code: mapTwilioError(code) })
    // After a disconnect in this same task (getUserMedia failed): the error is the close's cause.
    if (this.#pendingDisconnect) {
      if (this.#pendingDisconnect.cause !== 'failed') this.#pendingDisconnect = { cause: 'failed', code: mapTwilioError(code) }
      return
    }
    {
      const pending = { code }
      this.#pendingError = pending
      queueMicrotask(() => {
        if (this.#pendingError !== pending) return
        this.#pendingError = null
        if (this.#ended) return
        this.#emit({ type: 'error', code: mapTwilioError(pending.code), closed: this.status() === 'closed' })
      })
    }
  }

  #onDisconnect(): void {
    if (this.#ended && !this.#pendingDisconnect) {
      // A duplicate disconnect: passed through (the call machine absorbs it).
      this.#emit({ type: 'disconnected', cause: 'remote' })
      return
    }
    if (this.#pendingDisconnect) return
    this.#ended = true
    const pending = this.#pendingError
    this.#pendingError = null
    let cause: DisconnectCause = 'remote'
    let code: DialerErrorCode | undefined
    if (pending) {
      if (isCallOutcomeCode(pending.code, this.direction, this.#opened)) {
        cause = pending.code === 31486 ? 'busy' : 'no_answer'
      } else {
        cause = 'failed'
        code = mapTwilioError(pending.code)
      }
    }
    const held: { cause: DisconnectCause; code?: DialerErrorCode } = code ? { cause, code } : { cause }
    this.#pendingDisconnect = held
    queueMicrotask(() => {
      const out = this.#pendingDisconnect ?? held
      this.#pendingDisconnect = null
      this.#emit(out.code ? { type: 'disconnected', cause: out.cause, code: out.code } : { type: 'disconnected', cause: out.cause })
    })
  }

  /** A Device 'error' that names this call (device.js _onSignalingError emits it with the call). */
  deviceError(code: number | null): void {
    this.#onError(code)
  }

  status(): TransportCallStatus {
    try {
      return STATUS[this.#call?.status() ?? (this.#ended ? 'closed' : 'connecting')] ?? 'closed'
    } catch {
      return 'closed'
    }
  }

  accept(): void {
    try {
      this.#call?.accept()
    } catch {
      // Twilio refused: its 'error' event says why
    }
  }

  ignore(): void {
    this.#ignored = true
    try {
      this.#call?.ignore()
    } catch {
      // not pending any more: nothing to ignore
    }
  }

  disconnect(): void {
    if (!this.#call) {
      this.#wantDisconnect = true
      return
    }
    try {
      this.#call.disconnect()
    } catch {
      // already closed
    }
  }

  mute(muted: boolean): void {
    try {
      this.#call?.mute(muted)
    } catch {
      // not open
    }
  }

  sendDigits(digits: string): void {
    try {
      this.#call?.sendDigits(digits)
    } catch {
      // not open
    }
  }

  releaseMedia(): void {
    if (!this.#ignored) releaseSilentlyClosedCall(this.#call)
    for (const off of this.#detach.splice(0)) {
      try {
        off()
      } catch {
        // gone
      }
    }
  }

  on(listener: (event: TransportCallEvent) => void): () => void {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }
}
