// Projection of the internal call states onto protocol-2's public states
// (plan §6A): preparing → connecting; incoming → ringing; settling/closing →
// the last public state until closed. accepting → ringing (the plan said
// connecting): protocol-2's inbound order is ringing → open, so an accept in
// flight shows no extra state.

import type { CallState } from '@ibubbl/dialer-protocol'

/** The call machine's internal states. */
export type CallStatus =
  | 'preparing'
  | 'connecting'
  | 'ringing'
  | 'open'
  | 'reconnecting'
  | 'incoming'
  | 'accepting'
  | 'settling'
  | 'closing'
  | 'closed'

/** Every internal call state. */
export const CALL_STATUSES: readonly CallStatus[] = [
  'preparing', 'connecting', 'ringing', 'open', 'reconnecting', 'incoming', 'accepting', 'settling', 'closing', 'closed',
]

/** The public state of an internal one; `last` is the public state before settling/closing. */
export function project(status: CallStatus, last: CallState): CallState {
  switch (status) {
    case 'preparing':
    case 'connecting':
      return 'connecting'
    case 'incoming':
    case 'accepting':
    case 'ringing':
      return 'ringing'
    case 'open':
      return 'open'
    case 'reconnecting':
      return 'reconnecting'
    case 'settling':
    case 'closing':
      return last
    case 'closed':
      return 'closed'
  }
}
