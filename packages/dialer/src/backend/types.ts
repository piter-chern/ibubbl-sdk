// Wire shapes of the /embed/dialer/* routes the SDK calls with its dialer
// credential (`Authorization: Dialer t_<id>.<secret>`), as merged in backend
// PR-1 (imessage-platform-backend 968ad46, app/routers/dialer_embed.py).
// test/fixtures/backend-pr1.json holds one real-shaped example of each and
// test/contract/ checks the readers in wire-readers.ts against it. Field
// names are the backend's (snake_case).

import type { CallAllowance, DialerErrorCode, MintTokenResponse, TokenRequestReason } from '@ibubbl/dialer-protocol'

/** The app's token provider: its server mints with the API key (POST /v1/dialer/tokens). */
export type TokenProvider = (request: { sessionId: string | null; reason: TokenRequestReason }) => Promise<MintTokenResponse>

/** POST /embed/dialer/token → the voice token. `expires_at` is the SESSION's expiry; the JWT lives `ttl_seconds`. */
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
  line_number: string | null
  to: string
  contact_name: string | null
  allowance?: CallAllowance | null
}

/** A line as /lines/for describes it: `number` is null for a line that changed hands (#322). */
export type WirePreviewLine = { id: string; number: string | null; allowed: boolean; usable: boolean }

/** POST /embed/dialer/lines/for {to} → the "Calling from" preview (writes nothing). */
export type LinesForResponse = {
  /** The line a call with no line_id would dial from, or null (see reason). */
  line: { id: string; number: string | null } | null
  usable: boolean
  /** line_not_allowed | line_unusable when `line` is null. */
  reason: string | null
  /** A line to offer instead (#328), when there is one. */
  candidate: Record<string, unknown> | null
  conversation_line: WirePreviewLine | null
  texting_line: WirePreviewLine | null
  default_line: WirePreviewLine | null
}

/** GET /embed/dialer/calls/{id} (and, once the backend adds it, GET /calls/by-attempt/{attempt_id}). */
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
  calls: { id: string; direction: 'inbound' | 'outbound'; line_number: string | null; owned_here: boolean }[]
}

/** GET /embed/dialer/calls/{id}/outcome?attempt=1|2 (#457). `ringing` = not known yet; `answered_here` = this session's own claim. */
export type OutcomeResponse = { outcome: 'answered_elsewhere' | 'missed' | 'cancelled' | 'ringing' | 'answered_here' | 'unknown' }

/** What /calls/end ends: a call by id, or an SDK outbound call by its attempt (attempt_id: backend follow-up C2). */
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
