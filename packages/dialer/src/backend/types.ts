// Wire shapes of the /embed/dialer/* routes the SDK calls with its dialer
// credential (`Authorization: Dialer t_<id>.<secret>`). PLACEHOLDERS until
// backend PR-1 ships (plan §5 PR-1): PR-1 must match these, or this file
// changes with it. Field names are the backend's (snake_case).

import type { CallAllowance, DialerErrorCode, MintTokenResponse, TokenRequestReason } from '@ibubbl/dialer-protocol'

/** The app's token provider: its server mints with the API key (POST /v1/dialer/tokens). */
export type TokenProvider = (request: { sessionId: string | null; reason: TokenRequestReason }) => Promise<MintTokenResponse>

/** POST /embed/dialer/token → the voice token. */
export type VoiceTokenResponse = {
  token: string
  identity: string
  ttl_seconds: number
  expires_at: string | null
  allowance?: CallAllowance | null
}

/** POST /embed/dialer/calls/prepare (SDK sessions). */
export type PrepareRequest = { to: string; line_id?: string; idempotency_key: string }

/** What /calls/prepare returns. */
export type PrepareResponse = {
  attempt_id: string
  line_id: string
  line_number: string
  to: string
  contact_name: string | null
  allowance?: CallAllowance | null
}

/** A line as /lines/for returns it. */
export type WireLine = { id: string; number: string }

/** POST /embed/dialer/lines/for {to} → the "Calling from" preview (writes nothing). */
export type LinesForResponse = {
  conversation_line: WireLine | null
  texting_line: WireLine | null
  default_line: WireLine
  usable: boolean
  reason: string | null
}

/** GET /embed/dialer/calls/{id} (and GET /calls/by-attempt/{attempt_id}). */
export type CallDetailsResponse = {
  id: string
  direction: 'inbound' | 'outbound'
  line_id: string | null
  line_number: string | null
  contact_name: string | null
  status: string
}

/** GET /embed/dialer/calls/live → the same user's answered, unended calls. */
export type LiveCallsResponse = {
  data: { id: string; direction: 'inbound' | 'outbound'; line_number: string | null; owned_here: boolean }[]
}

/** GET /embed/dialer/calls/{id}/outcome?attempt=1|2 (#457). */
export type OutcomeResponse = { outcome: 'answered_elsewhere' | 'missed' | 'cancelled' | 'ringing' | 'unknown' }

/** What /calls/end ends: a call by id, or an SDK outbound call by its attempt. */
export type EndTarget = { call_id: string } | { attempt_id: string }

/** A failed backend call, mapped to a stable code (plan §6A error table). */
export class BackendError extends Error {
  /** The stable code. */
  readonly code: DialerErrorCode
  /** HTTP status; 0 when no answer came (network, timeout, CORS-less 500). */
  readonly status: number
  /** When the refusal may work again (Retry-After / retry_in_s / retry_at), or null. */
  readonly retryAfterMs: number | null
  /** The response's `detail` object (e.g. call_limit_reached's limit and allowance). */
  readonly detail: Readonly<Record<string, unknown>> | null
  /** X-Request-Id of the response, when there was one. */
  readonly requestId: string | null

  constructor(code: DialerErrorCode, message: string, extras: { status?: number; retryAfterMs?: number | null; detail?: Record<string, unknown> | null; requestId?: string | null } = {}) {
    super(message)
    this.name = 'BackendError'
    this.code = code
    this.status = extras.status ?? 0
    this.retryAfterMs = extras.retryAfterMs ?? null
    this.detail = extras.detail ?? null
    this.requestId = extras.requestId ?? null
  }
}
