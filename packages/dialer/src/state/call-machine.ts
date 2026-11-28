// The call state machine: transition(state, event) → {state, effects,
// outcome}. Pure. The engine feeds it every event and executes its effects.
//   outcome 'applied'       — a handler ran (state may be the same object if only effects came out)
//   outcome 'ignored'       — a late/duplicate event or a no-op command: same object, no effects
//   outcome 'stale'         — the event's ids belong to another call/attempt: same object, no effects
//   outcome 'invalid_state' — a user command that doesn't fit: same object, no effects; the API throws

import { CALL_EVENT_SOURCE, CALL_TABLE, newCallModel } from './call-machine.table.js'
import type { CallEvent, CallEventType, CallModel, Cell } from './call-machine.table.js'
import type { Effect } from './effects.js'

export type { CallEvent, CallEventType, CallModel, UserCallEvent } from './call-machine.table.js'
export { CALL_EVENT_SOURCE, CALL_EVENT_TYPES, CALL_TABLE } from './call-machine.table.js'

/** How a transition went. */
export type TransitionOutcome = 'applied' | 'ignored' | 'stale' | 'invalid_state'

/** A transition's result. */
export type CallTransition = { readonly state: CallModel; readonly effects: readonly Effect[]; readonly outcome: TransitionOutcome }

const NO_EFFECTS: readonly Effect[] = Object.freeze([])

/** Whether a non-user event belongs to another call or attempt. */
export function isStale(m: CallModel, e: CallEvent): boolean {
  if (!('callRef' in e)) return false
  if (e.callRef !== m.callRef) return true
  if (e.attemptId && m.attemptId && e.attemptId !== m.attemptId) return true
  if (e.callId && m.callId && e.callId !== m.callId) return true
  return false
}

/** One step of the call machine. */
export function transitionCall(m: CallModel, e: CallEvent): CallTransition {
  if (CALL_EVENT_SOURCE[e.type] !== 'user' && isStale(m, e)) return { state: m, effects: NO_EFFECTS, outcome: 'stale' }
  const cell = CALL_TABLE[m.status][e.type] as Cell<CallEventType>
  if (cell === 'ignored') return { state: m, effects: NO_EFFECTS, outcome: 'ignored' }
  if (cell === 'invalid_state') return { state: m, effects: NO_EFFECTS, outcome: 'invalid_state' }
  const step = (cell as (m: CallModel, e: CallEvent) => { state: CallModel; effects: readonly Effect[] } | null)(m, e)
  if (!step) return { state: m, effects: NO_EFFECTS, outcome: 'ignored' }
  return { state: step.state, effects: step.effects, outcome: 'applied' }
}

/** A new outbound call: prepare first (state preparing, public connecting). */
export function startOutboundCall(p: { callRef: string; to: string; lineId: string | null; idempotencyKey: string }): { state: CallModel; effects: readonly Effect[] } {
  const state = newCallModel({ status: 'preparing', callRef: p.callRef, direction: 'outbound', remoteNumber: p.to, lastPublic: 'connecting', lineId: p.lineId })
  return {
    state,
    effects: [
      { kind: 'backend.prepare', callRef: p.callRef, to: p.to, lineId: p.lineId, idempotencyKey: p.idempotencyKey },
      { kind: 'emit', target: 'call', callRef: p.callRef, event: { name: 'state', state: 'connecting', previous: null } },
    ],
  }
}

/** A new inbound ring (state incoming, public ringing); reads the call's line and contact when it has a call id. */
export function startInboundCall(p: { callRef: string; from: string; callId: string | null }): { state: CallModel; effects: readonly Effect[] } {
  const state = newCallModel({ status: 'incoming', callRef: p.callRef, direction: 'inbound', remoteNumber: p.from, lastPublic: 'ringing', callId: p.callId })
  return {
    state,
    effects: [
      { kind: 'emit', target: 'call', callRef: p.callRef, event: { name: 'state', state: 'ringing', previous: null } },
      ...(p.callId ? [{ kind: 'backend.callDetails', callRef: p.callRef, target: { callId: p.callId } } as const] : []),
    ],
  }
}
