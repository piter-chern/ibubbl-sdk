// The Twilio half of the error taxonomy (plan §6A): every Twilio code maps
// to exactly one protocol code with its fixed `retryable`; anything unmapped
// is unknown_error (raw detail only in debug logs). Codes verified against
// the pinned @twilio/voice-sdk 2.18.3 (es5|esm/twilio/errors/generated.js);
// twilio-errors.test.ts asserts each one still exists in the installed SDK.

import type { DialerErrorCode } from '@ibubbl/dialer-protocol'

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

/** A Twilio code as a protocol code. Close-reason codes seen as plain errors read as call_failed. */
export function mapTwilioError(code: number | null | undefined): DialerErrorCode {
  if (typeof code !== 'number') return 'unknown_error'
  const hit = BY_CODE.get(code)
  if (hit !== undefined) return hit ?? 'call_failed'
  if ((code >= 31000 && code < 32000) || (code >= 53000 && code < 54000)) return 'call_failed'
  return 'unknown_error'
}
