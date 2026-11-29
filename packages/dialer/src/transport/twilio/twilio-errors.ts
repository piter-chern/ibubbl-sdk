// The Twilio half of the error taxonomy (plan §6A): every Twilio code maps
// to exactly one protocol code with its fixed `retryable`; anything unmapped
// is unknown_error (raw detail only in debug logs). Codes verified against
// the pinned @twilio/voice-sdk 2.18.3 (es5|esm/twilio/errors/generated.js);
// twilio-errors.test.ts asserts each one still exists in the installed SDK.

import type { CallDirection, CallErrorFact, DialerErrorCode } from '@ibubbl/dialer-protocol'

/** One row of the table. */
export type TwilioErrorRow = { readonly codes: readonly number[]; readonly code: DialerErrorCode | null; readonly note: string }

/** The table (copied to the docs errors page). `code: null` = not an error: a close reason. */
export const TWILIO_ERROR_TABLE: readonly TwilioErrorRow[] = [
  { codes: [20101, 20104, 31204, 31205, 31201], code: 'token_unavailable', note: 'token dead/expired, or "Authorization error": renewal runs' },
  { codes: [31000, 31005, 31009, 53000, 53001, 53405], code: 'connection_failed', note: 'signalling or media connection' },
  { codes: [31401, 31402], code: 'microphone_unavailable', note: 'UserMedia permission denied / acquisition failed' },
  { codes: [31480, 31486, 31603], code: null, note: 'busy / no answer / declined: close reasons, not errors' },
  { codes: [31209], code: 'call_failed', note: 'reconnect attempt is not authorized' },
]

/** Token codes: the voice token is dead or expired; get a new one. */
export const TOKEN_DEAD_CODES: ReadonlySet<number> = new Set([20101, 20104, 31204, 31205, 31201])

const BY_CODE = new Map<number, DialerErrorCode | null>()
for (const row of TWILIO_ERROR_TABLE) for (const c of row.codes) BY_CODE.set(c, row.code)

/** SIP 486 Busy Here (with enableImprovedSignalingErrorPrecision). */
export const BUSY_CODE = 31486

/** Codes on an unanswered outbound call that mean the callee didn't pick up
 *  (SIP 480 Temporarily Unavailable, 603 Decline). */
export const NO_ANSWER_CODES: ReadonlySet<number> = new Set([31480, 31603])

/** A generic hang-up error (31005 Connection error, 31000 Unknown): with
 *  answerOnBridge this is how a callee that never answered can come back
 *  when there is no precise SIP code — but only when the end follows at once. */
export const GENERIC_HANGUP_CODES: ReadonlySet<number> = new Set([31005, 31000])

/** Whether a Twilio code on an unanswered outbound call is a close reason (busy / no answer),
 *  not something to report as an error. Moved here from @ibubbl/dialer-protocol: only the
 *  adapter knows Twilio codes. */
export function isCallOutcomeCode(code: number | null | undefined, direction: CallDirection, opened: boolean): boolean {
  return direction === 'outbound' && !opened && typeof code === 'number'
    && (code === BUSY_CODE || NO_ANSWER_CODES.has(code) || GENERIC_HANGUP_CODES.has(code))
}

/** A Twilio call error as the iBubbl-level fact protocol's closeReason takes (no Twilio code
 *  leaves this file). The cause is busy / no_answer / hangup_unclear only on an unanswered
 *  outbound call; anything else is failed. */
export function classifyTwilioError(code: number | null | undefined, direction: CallDirection, opened: boolean): CallErrorFact {
  const mapped = mapTwilioError(code)
  if (direction === 'outbound' && !opened && typeof code === 'number') {
    if (code === BUSY_CODE) return { cause: 'busy', code: mapped }
    if (NO_ANSWER_CODES.has(code)) return { cause: 'no_answer', code: mapped }
    if (GENERIC_HANGUP_CODES.has(code)) return { cause: 'hangup_unclear', code: mapped }
  }
  return { cause: 'failed', code: mapped }
}

/** A Twilio code as a protocol code. Close-reason codes seen as plain errors read as call_failed. */
export function mapTwilioError(code: number | null | undefined): DialerErrorCode {
  if (typeof code !== 'number') return 'unknown_error'
  const hit = BY_CODE.get(code)
  if (hit !== undefined) return hit ?? 'call_failed'
  if ((code >= 31000 && code < 32000) || (code >= 53000 && code < 54000)) return 'call_failed'
  return 'unknown_error'
}
