// Call states, directions and connection states: the words every iBubbl
// dialer surface (the embedded dialer's protocol 2, @ibubbl/dialer) shares.
// Ported from the dashboard's lib/embed-dialer-protocol.ts (origin/main
// 91bab12). Pure: no DOM, no clock, no vendor import.

/** The protocol version these types describe (`ibubbl:hello { protocol: 2 }`). */
export const PROTOCOL_VERSION = 2

/** Which way a call goes: `inbound` rang here, `outbound` was placed here. */
export type CallDirection = 'inbound' | 'outbound'

/** A call's state as the CRM sees it. connecting: outbound, placed, not yet
 *  ringing; ringing: outbound callee alerted (early_media says whether audio
 *  already plays), or inbound ringing here; open: media flows; reconnecting:
 *  media or signalling dropped, the voice service is recovering; closed:
 *  over, once. */
export type CallState = 'connecting' | 'ringing' | 'open' | 'reconnecting' | 'closed'

/** What the backend says happened to an inbound ring that stopped here
 *  without an answer (GET /embed/dialer/calls/{id}/outcome, Task #457). */
export type RingOutcome = 'answered_elsewhere' | 'missed' | 'cancelled'

/** The voice device's registration state (`ibubbl:connection`). */
export type DeviceConnectionState = 'unregistered' | 'registering' | 'registered' | 'destroyed'

/** Whether the browser says it is online. */
export type NetworkState = 'online' | 'offline'

/** Where an error happened (`ibubbl:error` source). */
export type ErrorSource = 'launch' | 'token' | 'microphone' | 'device' | 'call' | 'dial'

const DEVICE_STATES: ReadonlySet<string> = new Set(['unregistered', 'registering', 'registered', 'destroyed'])

/** A device state string as one of ours; anything unknown reads as unregistered. */
export function deviceConnectionState(state: unknown): DeviceConnectionState {
  return typeof state === 'string' && DEVICE_STATES.has(state) ? (state as DeviceConnectionState) : 'unregistered'
}

/** Call warning names are short kebab-case words (high-jitter, low-mos,
 *  ice-connectivity-lost, …); anything else is dropped (null). */
export function warningName(name: unknown): string | null {
  return typeof name === 'string' && /^[a-z0-9-]{1,64}$/.test(name) ? name : null
}
