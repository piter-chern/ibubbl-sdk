// Why a call closed. Pure, and vendor-free: the voice adapter classifies
// its own error codes into a CallErrorCause; this file never sees them.

import { errorInfo } from './errors.js'
import type { DialerErrorCode, DialerErrorInfo } from './errors.js'
import type { CallDirection, RingOutcome } from './states.js'

// Maintainers: a dialer sends only what it can prove (see closeReason). An
// inbound ring that stops without an answer here gets one bare 'cancel' from
// the voice service whatever happened, so the dialer asks the backend for the
// ring outcome: answered_elsewhere, missed or an inbound cancelled when it
// says so, not_answered_here when it can't. The voice service reports a busy
// signal and a refusal-as-busy (e.g. a concurrent-call cap) the same way, so
// iBubbl's call record may say 'failed' where the dialer says 'busy'.
/** Why a call closed. `completed`: answered, then hung up. `failed`: see
 *  `error`. `rejected`: declined here. `cancelled`: hung up before it was
 *  answered. `busy`: the callee was busy, or the call was refused as busy
 *  before it rang. `no_answer`: the callee didn't pick up. `missed`: an
 *  incoming call nobody answered. `answered_elsewhere`: another tab or app
 *  answered it. `not_answered_here`: it stopped ringing here and iBubbl
 *  couldn't say why. */
export type CloseReason =
  | 'completed'
  | 'failed'
  | 'rejected'
  | 'not_answered_here'
  | 'cancelled'
  | 'busy'
  | 'no_answer'
  | 'missed'
  | 'answered_elsewhere'

/** Every close reason, in the contract's order. */
export const CLOSE_REASONS: readonly CloseReason[] = [
  'completed', 'failed', 'rejected', 'not_answered_here', 'cancelled', 'busy', 'no_answer', 'missed', 'answered_elsewhere',
]

/** How a call error relates to the call's end, as the voice adapter classified it:
 *  `busy` / `no_answer` — the callee's answer, when it arrives on an unanswered outbound call;
 *  `hangup_unclear` — a generic hang-up error: no answer only when it came right before the end;
 *  `failed` — anything else. */
export type CallErrorCause = 'busy' | 'no_answer' | 'hangup_unclear' | 'failed'

/** One classified call error: its cause and the stable code it reports as. */
export type CallErrorFact = { cause: CallErrorCause; code: DialerErrorCode }

/** What the dialer knows when a call ends. Flags the dialer sets (declined,
 *  localHangup, forced) — never vendor event names: a device teardown
 *  rejects ringing calls, which must not read as a Decline. */
export type CloseFacts = {
  direction: CallDirection
  /** Media flowed here (the call was accepted). */
  opened: boolean
  /** The rep pressed Decline here (a local ignore). */
  declined: boolean
  /** The rep pressed Hang up here. */
  localHangup: boolean
  /** The dialer itself gave up on the call (it closed without an event). */
  forced: DialerErrorCode | null
  /** The call's first error, classified by the voice adapter. beforeEnd: the
   *  end followed it in the same synchronous task — the order for a hang-up
   *  that carries an error (busy: the error, then the disconnect). Media
   *  failures disconnect first and report after; an error the dialer acts on
   *  later (a forced disconnect) is not hang-up-shaped either. */
  error: (CallErrorFact & { beforeEnd: boolean }) | null
  /** Inbound only: what the backend said about a ring that stopped here
   *  without an answer (absent: it wasn't asked, or couldn't say). */
  elsewhere?: RingOutcome | null
}

/** The one close reason (and error, for `failed`) that the facts prove. */
export function closeReason(f: CloseFacts): { reason: CloseReason; error?: DialerErrorInfo } {
  if (f.declined && f.direction === 'inbound') return { reason: 'rejected' }
  if (f.forced) return { reason: 'failed', error: errorInfo(f.forced) }
  if (f.error) {
    if (!f.opened && f.direction === 'outbound') {
      if (f.error.cause === 'busy') return { reason: 'busy' }
      if (f.error.cause === 'no_answer') return { reason: 'no_answer' }
      if (f.error.cause === 'hangup_unclear' && f.error.beforeEnd) return { reason: 'no_answer' }
    }
    return { reason: 'failed', error: errorInfo(f.error.code) }
  }
  if (f.opened) return { reason: 'completed' }
  if (f.direction === 'outbound') return { reason: f.localHangup ? 'cancelled' : 'no_answer' }
  return { reason: f.elsewhere ?? 'not_answered_here' }
}

/** What a dialer does once a call 'error' has finished emitting:
 *  'none'    — the call already ended, or it was answered and goes on (an
 *              error alone never ends an answered call: e.g. DTMF that
 *              couldn't be sent while signalling reconnects);
 *  'end'     — the voice service closed it: run the end path;
 *  'give-up' — never answered and still not closed (e.g. stuck in
 *              'connecting' after a failed media setup): disconnect it. */
export function afterCallError(f: { ended: boolean; status: string | null; opened: boolean }): 'none' | 'end' | 'give-up' {
  if (f.ended) return 'none'
  if (f.status === 'closed') return 'end'
  if (f.opened) return 'none'
  return 'give-up'
}
