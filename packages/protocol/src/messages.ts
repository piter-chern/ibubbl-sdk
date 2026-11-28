// Protocol-2 message shapes and builders: what the embedded dialer tells the
// CRM page about calls, call quality, its connection and its errors. Ported
// from the dashboard's lib/embed-dialer-protocol.ts (origin/main 91bab12).
// Pure: the caller passes the time in.
//
// Never in a payload: access tokens, the session credential, the voice
// service's call ids. A call is named by call_ref (made per call) and
// call_id (the backend's calls.id).

import type { CallAllowance } from './allowance.js'
import type { CloseReason } from './close-reasons.js'
import { DIALER_ERRORS } from './errors.js'
import type { DialerErrorCode, DialerErrorInfo } from './errors.js'
import { PROTOCOL_VERSION } from './states.js'
import type { CallDirection, CallState, DeviceConnectionState, ErrorSource, NetworkState } from './states.js'

type CallFields = {
  protocol: 2
  call_ref: string
  call_id: string | null
  seq: number
  at: string
}

/** `ibubbl:call-state`: one call's state change. */
export type CallStateMessage = CallFields & {
  type: 'ibubbl:call-state'
  direction: CallDirection
  number: string
  state: CallState
  previous: CallState | null
  early_media?: boolean
  reason?: CloseReason
  duration_s?: number | null
  error?: DialerErrorInfo
}

/** `ibubbl:error`: one error, with its stable code. */
export type DialerErrorMessage = {
  type: 'ibubbl:error'
  protocol: 2
  code: DialerErrorCode
  retryable: boolean
  source: ErrorSource
  message: string
  at: string
  status?: number
  twilio_code?: number
  retry_in_s?: number
  call_ref?: string
  call_id?: string | null
}

/** A forwarded log line's level. */
export type LogLevel = 'warn' | 'error'

/** `ibubbl:log` (session option debug_log): one scrubbed warn/error line. */
export type DialerLogMessage = {
  type: 'ibubbl:log'
  protocol: 2
  level: LogLevel
  message: string
  at: string
}

/** `ibubbl:allowance`: the calling limits changed. */
export type DialerAllowanceMessage = {
  type: 'ibubbl:allowance'
  protocol: 2
  allowance: CallAllowance
  at: string
}

/** Every protocol-2 message. */
export type Protocol2Message =
  | { type: 'ibubbl:hello'; protocol: 2; at: string }
  | { type: 'ibubbl:connection'; protocol: 2; device: DeviceConnectionState; network: NetworkState; at: string }
  | CallStateMessage
  | (CallFields & { type: 'ibubbl:call-warning'; name: string })
  | (CallFields & { type: 'ibubbl:call-warning-cleared'; name: string })
  | (CallFields & { type: 'ibubbl:call-mute'; muted: boolean })
  | DialerErrorMessage
  | DialerLogMessage
  | DialerAllowanceMessage

/** A time in ms as the ISO string every message carries. */
export const isoAt = (ms: number): string => new Date(ms).toISOString()

/** `ibubbl:hello`. */
export function helloMessage(nowMs: number): Protocol2Message {
  return { type: 'ibubbl:hello', protocol: PROTOCOL_VERSION, at: isoAt(nowMs) }
}

/** `ibubbl:connection`. */
export function connectionMessage(device: DeviceConnectionState, network: NetworkState, nowMs: number): Protocol2Message {
  return { type: 'ibubbl:connection', protocol: PROTOCOL_VERSION, device, network, at: isoAt(nowMs) }
}

/** `ibubbl:allowance`. */
export function allowanceMessage(allowance: CallAllowance, nowMs: number): DialerAllowanceMessage {
  return { type: 'ibubbl:allowance', protocol: PROTOCOL_VERSION, allowance, at: isoAt(nowMs) }
}

/** The optional parts of an error message. */
export type ErrorExtras = {
  status?: number
  twilioCode?: number | null
  retryInMs?: number | null
  callRef?: string | null
  callId?: string | null
}

/** One ibubbl:error. Optional fields appear only when known (no undefined
 *  keys: postMessage would carry them). */
export function errorMessage(
  code: DialerErrorCode,
  source: ErrorSource,
  message: string,
  nowMs: number,
  extras: ErrorExtras = {},
): DialerErrorMessage {
  const out: DialerErrorMessage = {
    type: 'ibubbl:error',
    protocol: PROTOCOL_VERSION,
    code,
    retryable: DIALER_ERRORS[code].retryable,
    source,
    message: message.slice(0, 300),
    at: isoAt(nowMs),
  }
  if (typeof extras.status === 'number' && extras.status > 0) out.status = extras.status
  if (typeof extras.twilioCode === 'number') out.twilio_code = extras.twilioCode
  if (typeof extras.retryInMs === 'number') out.retry_in_s = Math.max(0, Math.round(extras.retryInMs / 1000))
  if (extras.callRef) {
    out.call_ref = extras.callRef
    out.call_id = extras.callId ?? null
  }
  return out
}

/** An ibubbl:dial from the CRM: null when it isn't one or comes from another
 *  origin (ignored, never answered: no oracle for other sites), else whether
 *  its number could be read. */
export function readDialRequest(
  event: { origin?: unknown; data?: unknown },
  allowedOrigin: string | null,
  normalize: (raw: string | null) => string | null,
): { to: string } | { invalid: true } | null {
  if (!allowedOrigin || event.origin !== allowedOrigin) return null
  const data = event.data as { type?: unknown; to?: unknown } | null
  if (!data || typeof data !== 'object' || data.type !== 'ibubbl:dial') return null
  const to = normalize(typeof data.to === 'string' ? data.to : null)
  return to ? { to } : { invalid: true }
}

/** What the rep typed (or the CRM sent), as E.164, or null if it can't be
 *  one. US/Canada numbers may be written without +1; any other country
 *  needs its +. The backend re-checks everything (and blocks international
 *  calls); this only decides whether a call can be attempted. Ported from
 *  the dashboard's lib/embed-dialer-core.ts. */
export function normalizeDialInput(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  let s = raw.normalize('NFKC').trim().replace(/^tel:/i, '').replace(/[\s\-().]/g, '')
  if (s.startsWith('00')) s = '+' + s.slice(2)
  if (s.startsWith('+')) {
    return /^\+[1-9]\d{7,14}$/.test(s) ? s : null
  }
  if (!/^\d+$/.test(s)) return null
  if (s.length === 10) return '+1' + s
  if (s.length === 11 && s.startsWith('1')) return '+' + s
  return null
}
