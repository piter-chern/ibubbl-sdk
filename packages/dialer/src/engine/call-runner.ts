// Glue between one voice call handle and the call state machine: every
// transport event becomes a call event tagged with the call's ref (and its
// call id when the transport knows it), so an event from an earlier call's
// handle is dropped as stale.

import type { CallEvent } from '../state/call-machine.js'
import type { TransportCallEvent, VoiceCallHandle } from '../transport/voice-transport.js'

/** A transport call event as a call machine event. */
export function toCallEvent(callRef: string, handle: VoiceCallHandle, ev: TransportCallEvent, now: number): CallEvent {
  const ids = { callRef, callId: handle.callId }
  switch (ev.type) {
    case 'ringing': return { type: 'ringing', earlyMedia: ev.earlyMedia, ...ids }
    case 'accepted': return { type: 'accepted', at: now, ...ids }
    case 'reconnecting': return { type: 'reconnecting', ...ids }
    case 'reconnected': return { type: 'reconnected', ...ids }
    case 'disconnected': return { type: 'disconnected', cause: ev.cause, code: ev.code, ...ids }
    case 'cancelled': return { type: 'cancelled', ...ids }
    case 'rejected': return { type: 'rejected', ...ids }
    case 'error': return { type: 'error', code: ev.code, closed: ev.closed, ...ids }
    case 'transportClosed': return { type: 'transportClosed', ...ids }
    case 'audioArrived': return { type: 'audioArrived', ...ids }
    case 'warning': return { type: 'warning', name: ev.name, ...ids }
    case 'warningCleared': return { type: 'warningCleared', name: ev.name, ...ids }
    case 'muted': return { type: 'muted', muted: ev.muted, ...ids }
  }
}

/** Binds a handle's events to `dispatch`; returns the unbind function. */
export function bindCall(callRef: string, handle: VoiceCallHandle, now: () => number, dispatch: (event: CallEvent) => void): () => void {
  return handle.on((ev) => {
    try {
      dispatch(toCallEvent(callRef, handle, ev, now()))
    } catch {
      // never throw inside the transport's own event handlers
    }
  })
}
