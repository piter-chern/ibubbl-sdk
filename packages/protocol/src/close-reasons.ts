// Why a call closed. Ported from the dashboard's lib/embed-dialer-protocol.ts
// (origin/main 91bab12). Pure.

import { errorForTwilio, errorInfo } from './errors.js'
import type { DialerErrorCode, DialerErrorInfo } from './errors.js'
import type { CallDirection, RingOutcome } from './states.js'

/** Why a call closed. The contract lists all of them; a dialer sends only
 *  what it can prove (see closeReason). An inbound ring that stops without
 *  an answer here gets one bare 'cancel' from the voice service whatever
 *  happened, so the dialer asks the backend (Task #457): answered_elsewhere,
 *  missed or an inbound cancelled when it says so, not_answered_here when it
 *  can't. */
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
  /** The call's first voice-service error. beforeEnd: the end followed it in
   *  the same synchronous task — the order for a HANGUP that carries an error
   *  (busy: the error, then the disconnect). Media failures disconnect first
   *  and report after; an error the dialer acts on later (a forced
   *  disconnect) is not HANGUP-shaped either. */
  error: { code: number | null; beforeEnd: boolean } | null
  /** Inbound only: what the backend said about a ring that stopped here
   *  without an answer (absent: it wasn't asked, or couldn't say). */
  elsewhere?: RingOutcome | null
}

/** Codes on an unanswered outbound call that mean the callee didn't pick up
 *  (SIP 480 Temporarily Unavailable, 603 Decline). */
const NO_ANSWER_CODES: ReadonlySet<number> = new Set([31480, 31603])

/** A generic HANGUP error (31005 Connection error, 31000 Unknown): with
 *  answerOnBridge this is how a callee that never answered can come back
 *  when there is no precise SIP code. */
const GENERIC_HANGUP_CODES: ReadonlySet<number> = new Set([31005, 31000])

/** The one close reason (and error, for `failed`) that the facts prove. */
export function closeReason(f: CloseFacts): { reason: CloseReason; error?: DialerErrorInfo } {
  if (f.declined && f.direction === 'inbound') return { reason: 'rejected' }
  if (f.forced) return { reason: 'failed', error: errorInfo(f.forced) }
  if (f.error) {
    const code = f.error.code
    if (!f.opened && f.direction === 'outbound' && code !== null) {
      if (code === 31486) return { reason: 'busy' }
      if (NO_ANSWER_CODES.has(code)) return { reason: 'no_answer' }
      if (f.error.beforeEnd && GENERIC_HANGUP_CODES.has(code)) return { reason: 'no_answer' }
    }
    return { reason: 'failed', error: errorInfo(errorForTwilio(code, 'call')) }
  }
  if (f.opened) return { reason: 'completed' }
  if (f.direction === 'outbound') return { reason: f.localHangup ? 'cancelled' : 'no_answer' }
  return { reason: f.elsewhere ?? 'not_answered_here' }
}

/** Whether an error code on an unanswered outbound call is a close reason
 *  (busy / no answer), not something to report as an error. */
export function isCallOutcomeCode(code: number | null | undefined, direction: CallDirection, opened: boolean): boolean {
  return direction === 'outbound' && !opened && typeof code === 'number'
    && (code === 31486 || NO_ANSWER_CODES.has(code) || GENERIC_HANGUP_CODES.has(code))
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
