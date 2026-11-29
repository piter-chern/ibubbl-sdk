// Wire shapes shared by the browser SDK and the server helpers: what
// POST /v1/dialer/tokens returns (your server mints it with your API key and
// hands it to the browser's tokenProvider). Field names are the backend's
// (snake_case). PLACEHOLDER until backend PR-1 ships: plan §5 PR-1 is the
// contract, and PR-1 must match these shapes (or this file changes with it).

import type { CallAllowance } from './allowance.js'

/** One line the session may call from. */
export type DialerLine = { id: string; number: string }

/** The body your server sends to POST /v1/dialer/tokens (API key auth). */
export type MintTokenRequest = {
  /** 1–20 line ids the session may use. */
  line_ids: string[]
  /** One of line_ids; the line calls use when nothing else decides. */
  default_line_id?: string
  /** Your user's id: an opaque label, not an email. */
  external_user_id: string
  /** 1–10 origins the browser may call from. */
  allowed_origins: string[]
  /** Ring this session for inbound calls (default true). */
  inbound?: boolean
  /** Reuse a session: only when customer, key, user, lines and origins all match (else 409 session_mismatch). */
  session_id?: string
  /** Session lifetime, 300–86400 s (default 8 h). */
  ttl_seconds?: number
  /** Play the ringtone for incoming calls (stored on the session). */
  play_incoming_ringtone?: boolean
  /** Forward the voice engine's warn/error lines to the page (stored on the session). */
  debug_log?: boolean
}

/** What POST /v1/dialer/tokens returns; also what a tokenProvider resolves to. */
export type MintTokenResponse = {
  /** The dialer credential (`t_<id>.<secret>`), valid 15 minutes. */
  token: string
  session_id: string
  /** When `token` expires (ISO 8601). */
  expires_at: string
  /** When the session itself ends (ISO 8601). After that, mint without `session_id`. */
  session_expires_at: string
  lines: DialerLine[]
  default_line_id: string
  inbound: boolean
  /** Calls one token may place; the SDK fetches a new token before the next. */
  max_calls_per_token: number
  /** The session's stored ringtone setting. */
  play_incoming_ringtone: boolean
  /** The session's stored debug-log setting. */
  debug_log: boolean
  allowance: CallAllowance | null
}

/** Why the SDK asks for a token. */
export type TokenRequestReason = 'start' | 'refresh' | 'call_limit' | 'restart' | 'reconnect'

/** Whether a value has the shape of a MintTokenResponse (the browser checks
 *  what the app's server handed it). */
export function isMintTokenResponse(value: unknown): value is MintTokenResponse {
  const v = value as Partial<MintTokenResponse> | null
  return !!v && typeof v === 'object'
    && typeof v.token === 'string' && v.token.length > 0
    && typeof v.session_id === 'string' && v.session_id.length > 0
    && typeof v.expires_at === 'string'
    && Array.isArray(v.lines) && v.lines.every((l) => !!l && typeof l.id === 'string' && typeof l.number === 'string')
    && typeof v.default_line_id === 'string'
    && typeof v.inbound === 'boolean'
    && typeof v.max_calls_per_token === 'number'
}
