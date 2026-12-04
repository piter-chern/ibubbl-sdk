// mintToken(): POST /v1/dialer/tokens with your API key. What it returns
// is what the browser's tokenProvider resolves to, unchanged.

import { isMintTokenResponse } from '@ibubbl/dialer-protocol'
import type { MintTokenRequest, MintTokenResponse } from '@ibubbl/dialer-protocol'
import { apiRequest, IbubblApiError, resolveServerOptions } from './http.js'
import type { ServerOptions } from './http.js'

/** Options for `mintToken()`. */
export type MintTokenOptions = ServerOptions & {
  /** Give up after this long (default 10 s). */
  readonly timeoutMs?: number
  /** Cancels the request. */
  readonly signal?: AbortSignal
}

export type { MintTokenRequest, MintTokenResponse }

const MINT_TIMEOUT_MS = 10_000

/**
 * Mints a dialer token for one of your users (POST /v1/dialer/tokens, 30 a
 * minute per account). Call it from your server, inside the endpoint your
 * page's `tokenProvider` calls, and return the result to the page as is.
 * Pass the page's `sessionId` back as `session_id` so the session (and its
 * call limits) is reused.
 *
 * It never retries by itself (each call mints a new token; the browser SDK
 * already retries its tokenProvider with backoff). It rejects with an
 * IbubblApiError: `unauthorized` (401); `dialer_not_enabled` or `forbidden`
 * (403); `line_not_found` (404); `session_mismatch` or `session_ended` (409:
 * mint again without `session_id`); `invalid_line_ids`,
 * `invalid_default_line_id`, `line_unavailable`, `invalid_allowed_origins`,
 * `invalid_external_user_id`, `invalid_ttl` or `validation_error` (422);
 * `rate_limited` (429, `retryAfterSeconds`); `call_limits_unavailable` (503,
 * retryable); `connection_failed` (status 0).
 *
 * @example
 * // POST /my-server/ibubbl-token (your own auth decides who the user is)
 * app.post('/my-server/ibubbl-token', async (req, res) => {
 *   const token = await mintToken({
 *     line_ids: [process.env.IBUBBL_LINE_ID!],
 *     external_user_id: currentUserId(req), // your own auth: an opaque id, never an email
 *     allowed_origins: ['https://app.example.com'],
 *     ...(req.body.sessionId ? { session_id: req.body.sessionId } : {}),
 *   }, { apiKey: process.env.IBUBBL_API_KEY! })
 *   res.json(token)
 * })
 */
export async function mintToken(request: MintTokenRequest, options: MintTokenOptions): Promise<MintTokenResponse> {
  const o = resolveServerOptions(options, 'mintToken()')
  const r = request as Partial<MintTokenRequest> | null
  if (!r || typeof r !== 'object') throw new TypeError('mintToken() takes the token request as its first argument.')
  if (!Array.isArray(r.line_ids) || r.line_ids.length === 0) throw new TypeError('mintToken(): line_ids needs at least one line id.')
  if (typeof r.external_user_id !== 'string' || !r.external_user_id) throw new TypeError('mintToken(): external_user_id is required (your user\'s opaque id).')
  if (!Array.isArray(r.allowed_origins) || r.allowed_origins.length === 0) throw new TypeError('mintToken(): allowed_origins needs at least one origin.')
  const res = await apiRequest(o, {
    method: 'POST',
    path: '/v1/dialer/tokens',
    body: request,
    timeoutMs: options.timeoutMs ?? MINT_TIMEOUT_MS,
    signal: options.signal,
  })
  if (!isMintTokenResponse(res.body)) {
    throw new IbubblApiError(res.status, 'unknown_error', 'POST /v1/dialer/tokens answered with an unexpected body.', { requestId: res.requestId })
  }
  return res.body
}
