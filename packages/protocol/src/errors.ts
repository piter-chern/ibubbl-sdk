// The stable error codes of every iBubbl dialer surface, and the mappers
// from backend refusals to them. The SDK's own codes are added at the end.
// Pure.

import type { ErrorSource } from './states.js'

/** The stable set of error codes. `retryable` is fixed per code: whether
 *  trying the same thing again later can work. Never rename or remove one;
 *  add new ones (snake_case, matching the backend's `detail.error`). */
export const DIALER_ERRORS = {
  /** The embedded dialer's launch link is not valid. Embedded dialer only; `@ibubbl/dialer` never reports it. */
  link_invalid: { retryable: false },
  /** The embedded dialer's launch link was already used. Embedded dialer only; `@ibubbl/dialer` never reports it. */
  link_used: { retryable: false },
  /** The embedded dialer's launch link expired. Embedded dialer only; `@ibubbl/dialer` never reports it. */
  link_expired: { retryable: false },
  /** The page's origin is not one the session allows. */
  origin_not_allowed: { retryable: false },
  /** The dialer session ended (revoked, expired, or its credential is wrong). */
  session_ended: { retryable: false },
  /** Calling from a dialer is not enabled for this account. */
  dialer_not_enabled: { retryable: false },
  /** The iBubbl account is not active. */
  account_inactive: { retryable: false },
  /** Too many requests; wait and retry (`retry_in_s`). */
  rate_limited: { retryable: true },
  /** A calling token could not be obtained or renewed; renewal keeps trying. */
  token_unavailable: { retryable: true },
  /** The microphone is denied, missing or in use. */
  microphone_unavailable: { retryable: false },
  /** iBubbl or the voice service could not be reached. */
  connection_failed: { retryable: true },
  /** The call failed. */
  call_failed: { retryable: true },
  /** The number can't be read as a phone number. */
  invalid_number: { retryable: false },
  /** Calls to this number are not allowed (international or premium). */
  number_not_allowed: { retryable: false },
  /** No line can place or take this call. */
  line_unavailable: { retryable: false },
  /** The request was refused for another reason. */
  request_refused: { retryable: false },
  /** A call over one of the account's calling limits; `retry_in_s` says when
   *  the reported limit frees up. */
  call_limit_reached: { retryable: true },

  // ---- @ibubbl/dialer ------------------------------------------------------
  /** Warning only: the browser blocks audio until a click calls enableAudio(). */
  audio_blocked: { retryable: false },
  /** The call is live in another tab or app of the same user (the same `external_user_id`); only that session can end it. Another user's call is `call_not_found`. */
  call_owned_elsewhere: { retryable: false },
  /** The contact opted out of calls. */
  number_suppressed: { retryable: false },
  /** The chosen (or conversation) line is not one this session may call from. */
  line_not_allowed: { retryable: false },
  /** The conversation's line can't place calls now; pick another line. */
  line_unusable: { retryable: false },
  /** The command doesn't fit the current state, or an argument is invalid (e.g. accept() on a closed call, sendDigits('abc')). */
  invalid_state: { retryable: false },
  /** The token or session belongs to a different session than the live one. */
  session_mismatch: { retryable: false },
  /** This idempotency key already placed a call (`call_id` says which). */
  idempotency_key_used: { retryable: false },
  /** This idempotency key was used for a different request. */
  idempotency_conflict: { retryable: false },
  /** The prepared call attempt expired before it was placed; place it again. */
  attempt_expired: { retryable: true },
  /** The dialer token used up its calls; a new token is fetched first. */
  token_call_limit: { retryable: true },
  /** The dialer token expired or was released: the SDK gets a new one through your tokenProvider. */
  token_expired: { retryable: true },
  /** The opt-out check couldn't run (it failed or timed out), so the call was not placed (503). Retry
   *  with the same idempotency key: it never places a second call. */
  suppression_unavailable: { retryable: true },
  /** A line id the session asked for does not exist on the account. */
  line_not_found: { retryable: false },
  /** This dialer session can't see that call: unknown, another session's, too old, or not
   *  recorded yet. The SDK's answer to a 404 not_found on a route that names one call. */
  call_not_found: { retryable: false },
  /** Anything not mapped to a code above. */
  unknown_error: { retryable: false },
} as const

/** One of the stable error codes. */
export type DialerErrorCode = keyof typeof DIALER_ERRORS

/** A code with its fixed `retryable`. */
export type DialerErrorInfo = { code: DialerErrorCode; retryable: boolean }

/** Whether a string is one of the stable codes. */
export function isDialerErrorCode(code: unknown): code is DialerErrorCode {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(DIALER_ERRORS, code)
}

/** A code with its fixed `retryable`. */
export function errorInfo(code: DialerErrorCode): DialerErrorInfo {
  return { code, retryable: DIALER_ERRORS[code].retryable }
}

/** The code a failed transport or server error falls back to, by where it
 *  happened: always a retryable one. */
function transientFor(source: ErrorSource): DialerErrorCode {
  switch (source) {
    case 'token': return 'token_unavailable'
    case 'call':
    case 'dial': return 'call_failed'
    case 'microphone': return 'microphone_unavailable'
    default: return 'connection_failed'
  }
}

/** Backend codes that are the same code here. */
const SAME_CODE: ReadonlySet<string> = new Set([
  'origin_not_allowed', 'session_ended', 'account_inactive', 'rate_limited', 'call_limit_reached',
  'number_suppressed', 'line_not_allowed', 'line_unusable', 'session_mismatch', 'idempotency_key_used',
  'idempotency_conflict', 'attempt_expired', 'token_call_limit', 'token_expired', 'suppression_unavailable', 'line_not_found', 'line_unavailable',
  'call_owned_elsewhere', 'dialer_not_enabled', 'call_not_found',
])

/** A refusal from the dialer's backend routes (status + the
 *  response's `detail.error`; status 0 = the request never got an answer)
 *  as a stable code. `source` is where it happened: /launch is the only
 *  place where invalid_credential means a wrong launch link rather than an
 *  ended session. */
export function errorForApi(
  failure: { status: number; code: string | null | undefined },
  source: ErrorSource,
): DialerErrorCode {
  switch (failure.code) {
    case 'launch_used': return 'link_used'
    case 'launch_expired': return 'link_expired'
    case 'invalid_credential': return source === 'launch' ? 'link_invalid' : 'session_ended'
    case 'not_found': return 'dialer_not_enabled'
    case 'invalid_phone':
    case 'call_number_unreadable': return 'invalid_number'
    case 'international_calling_disabled':
    case 'premium_calling_disabled': return 'number_not_allowed'
    case 'no_active_line':
    case 'no_owner_rep': return 'line_unavailable'
  }
  if (typeof failure.code === 'string' && SAME_CODE.has(failure.code)) return failure.code as DialerErrorCode
  const status = failure.status
  if (status === 429) return 'rate_limited'
  if (status === 0 || status >= 500) return transientFor(source)
  if (status === 401) return source === 'launch' ? 'link_invalid' : 'session_ended'
  if (status === 404) return 'dialer_not_enabled'
  return 'request_refused'
}

/** A short English line for a getUserMedia rejection (DOMException name). */
export function microphoneMessage(name: string | null | undefined): string {
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError': return 'The browser or the CRM’s iframe refused the microphone.'
    case 'NotFoundError':
    case 'OverconstrainedError': return 'No microphone was found.'
    case 'NotReadableError':
    case 'AbortError': return 'The microphone is in use by another app.'
  }
  return 'The microphone could not be opened.'
}

/** Why a microphone could not be used, from a getUserMedia rejection's
 *  DOMException name (an error's `detail`). */
export type MicrophoneDetail = 'denied' | 'not_found' | 'in_use' | 'unknown'

/** A getUserMedia rejection's DOMException name as a `detail`. */
export function microphoneDetail(name: string | null | undefined): MicrophoneDetail {
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError': return 'denied'
    case 'NotFoundError':
    case 'OverconstrainedError': return 'not_found'
    case 'NotReadableError':
    case 'AbortError': return 'in_use'
  }
  return 'unknown'
}
