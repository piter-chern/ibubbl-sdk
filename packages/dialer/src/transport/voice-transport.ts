// The iBubbl-owned voice transport interfaces. The voice engine adapter
// (transport/voice-engine/) implements them; nothing outside it knows a vendor
// type, code, id or class. Errors arrive here already as protocol codes.

import type { DialerErrorCode } from '@ibubbl/dialer-protocol'
import type { AudioRoutingPort } from './audio-routing.js'

/** Why the transport ended a call. */
export type DisconnectCause = 'remote' | 'busy' | 'no_answer' | 'failed'

/** A voice call's own status, as the transport sees it. */
export type TransportCallStatus = 'pending' | 'connecting' | 'ringing' | 'open' | 'reconnecting' | 'closed'

/** What a voice call reports. Duplicates and late events are passed through
 *  unchanged; the call state machine absorbs them. */
export type TransportCallEvent =
  | { readonly type: 'ringing'; readonly earlyMedia: boolean }
  | { readonly type: 'accepted' }
  | { readonly type: 'reconnecting' }
  | { readonly type: 'reconnected' }
  | { readonly type: 'disconnected'; readonly cause: DisconnectCause; readonly code?: DialerErrorCode }
  | { readonly type: 'cancelled' }
  | { readonly type: 'rejected' }
  /** closed: the transport already closed the call (no disconnect follows). */
  | { readonly type: 'error'; readonly code: DialerErrorCode; readonly closed: boolean }
  | { readonly type: 'transportClosed' }
  | { readonly type: 'audioArrived' }
  | { readonly type: 'warning'; readonly name: string }
  | { readonly type: 'warningCleared'; readonly name: string }
  | { readonly type: 'muted'; readonly muted: boolean }

/** One voice call. Every command is safe in any state (a no-op where it can't apply). */
export interface VoiceCallHandle {
  readonly direction: 'inbound' | 'outbound'
  /** The other party's number (inbound: the caller). */
  readonly remoteNumber: string
  /** The backend's calls.id when the transport carries it (inbound), else null. */
  readonly callId: string | null
  status(): TransportCallStatus
  accept(): void
  /** Local only: stops ringing here, never ends the ring for others (#455). */
  ignore(): void
  disconnect(): void
  mute(muted: boolean): void
  sendDigits(digits: string): void
  /** Frees the microphone and media of a call the transport closed silently (#479). Idempotent. */
  releaseMedia(): void
  on(listener: (event: TransportCallEvent) => void): () => void
}

/** What the device reports. */
export type TransportDeviceEvent =
  | { readonly type: 'registering' }
  /** A device was created (its shared AudioContext exists from now on). */
  | { readonly type: 'deviceCreated' }
  | { readonly type: 'registered' }
  | { readonly type: 'unregistered' }
  | { readonly type: 'tokenWillExpire' }
  /** The voice token is dead or expired: get a new one. */
  | { readonly type: 'tokenRejected' }
  | { readonly type: 'deviceError'; readonly code: DialerErrorCode }
  | { readonly type: 'incoming'; readonly call: VoiceCallHandle }
  | { readonly type: 'log'; readonly level: 'warn' | 'error'; readonly line: string }

/** How the device is set up (from the Dialer options). */
export type VoiceDeviceOptions = {
  /** Ask before leaving the page during an answered call. */
  readonly closeProtection: boolean
  /** Forward the voice SDK's warn/error lines (scrubbed) to the log. */
  readonly debugLog: boolean
}

/** The voice transport: one device, its calls, its audio. */
export interface VoiceTransport {
  readonly audio: AudioRoutingPort
  /** Creates the device on the first call (then only updates its token) and registers for incoming calls. */
  register(token: string, options: VoiceDeviceOptions): Promise<void>
  /** Stops ringing here for inbound calls (leaves the shared ring); calls in progress go on. */
  unregister(): void
  updateToken(token: string): void
  /** Places an outbound call for a prepared attempt. Events come later on the handle. */
  connect(params: { attemptId: string; to: string }): VoiceCallHandle
  /** Destroys the device (and its calls). The transport can register again afterwards. */
  destroy(): void
  on(listener: (event: TransportDeviceEvent) => void): () => void
}
