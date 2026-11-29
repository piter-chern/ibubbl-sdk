// The small fetch wrapper the server helpers share: API-key auth, a timeout,
// and one error type built from the backend's `{"detail": {"error",
// "message"}}` envelope (status, code, Retry-After, X-Request-Id). It never
// puts the API key in an error, a message or a URL.

/** The default iBubbl API. */
export const DEFAULT_API_BASE_URL = 'https://api.ibubbl.com'

/** A `fetch` (Node's global one by default). */
export type FetchFunction = (input: string, init: {
  method: string
  headers: Record<string, string>
  body?: string
  signal: AbortSignal
}) => Promise<Response>

/** What every server helper needs. */
export type ServerOptions = {
  /** Your iBubbl API key (`ib_pk_…`). Server only: it must never reach a browser. */
  readonly apiKey: string
  /** The iBubbl API (default https://api.ibubbl.com). https only; http:// just for localhost / 127.0.0.1 / [::1]. */
  readonly apiBaseUrl?: string
  /** A fetch implementation (default: Node's global `fetch`). */
  readonly fetch?: FetchFunction
}

/**
 * An error from the iBubbl API, or from reaching it.
 *
 * `code` is the backend's stable snake_case code (`unauthorized`,
 * `rate_limited`, `cursor_expired`, `session_mismatch`, …). Without one:
 * `connection_failed` (status 0: network error or timeout) or
 * `unknown_error` (an answer that isn't the iBubbl envelope).
 */
export class IbubblApiError extends Error {
  /** The HTTP status; 0 when no answer arrived (network error, timeout). */
  readonly status: number
  /** The stable snake_case error code. */
  readonly code: string
  /** True when the same request may succeed later (network, timeout, 408, 429, 5xx). */
  readonly retryable: boolean
  /** Seconds the API asked to wait (the Retry-After header), or null. */
  readonly retryAfterSeconds: number | null
  /** The API's request id (X-Request-Id), for support; null when there is none. */
  readonly requestId: string | null

  /** An API error; the helpers create these, apps only read them. */
  constructor(status: number, code: string, message: string, extra: { retryAfterSeconds?: number | null; requestId?: string | null } = {}) {
    super(message)
    this.name = 'IbubblApiError'
    this.status = status
    this.code = code
    this.retryable = status === 0 || status === 408 || status === 429 || status >= 500
    this.retryAfterSeconds = extra.retryAfterSeconds ?? null
    this.requestId = extra.requestId ?? null
  }
}

/** The hosts `apiBaseUrl` may reach over plain http (URL.hostname spelling). */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Validated options with defaults. */
export type ResolvedServerOptions = {
  readonly apiKey: string
  readonly baseUrl: string
  readonly fetch: FetchFunction
}

/** Checks the options every helper shares; throws TypeError on bad ones. */
export function resolveServerOptions(options: ServerOptions | undefined, who: string): ResolvedServerOptions {
  const o = (options ?? {}) as Partial<ServerOptions>
  if (typeof o.apiKey !== 'string' || o.apiKey.trim() === '') throw new TypeError(`${who} needs your iBubbl API key (apiKey).`)
  if (/^bearer\s/i.test(o.apiKey)) throw new TypeError(`${who}: pass the API key alone, without "Bearer ".`)
  const base = o.apiBaseUrl ?? DEFAULT_API_BASE_URL
  let url: URL
  try {
    url = new URL(base)
  } catch {
    throw new TypeError(`${who}: apiBaseUrl is not a URL.`)
  }
  // The API key travels in a header: plain http only to this machine (a local backend), never over a network.
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))) {
    throw new TypeError(`${who}: apiBaseUrl must be https:// (http:// only for localhost, 127.0.0.1 or [::1]), so the API key is never sent in cleartext.`)
  }
  if (url.username || url.password) throw new TypeError(`${who}: apiBaseUrl must not contain credentials.`)
  const fetchImpl: unknown = o.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new TypeError(`${who}: no fetch available; pass options.fetch.`)
  return { apiKey: o.apiKey, baseUrl: base.replace(/\/+$/, ''), fetch: fetchImpl as FetchFunction }
}

/** One request. */
export type ApiRequest = {
  readonly method: 'GET' | 'POST'
  /** The path with its query string, e.g. `/v1/event-feed?wait=25`. */
  readonly path: string
  readonly body?: unknown
  readonly timeoutMs: number
  /** Aborts the request (e.g. a stop()); an abort rejects with the signal's reason. */
  readonly signal?: AbortSignal | undefined
}

/** A successful answer. */
export type ApiResponse = { readonly status: number; readonly body: unknown; readonly requestId: string | null }

/** Reads Retry-After: delay-seconds or an HTTP date; null when absent or unreadable. */
export function parseRetryAfter(value: string | null, nowMs: number): number | null {
  if (value === null) return null
  const v = value.trim()
  if (/^\d+$/.test(v)) return Number(v)
  const at = Date.parse(v)
  if (Number.isNaN(at)) return null
  return Math.max(0, Math.ceil((at - nowMs) / 1000))
}

/** Sends one request; resolves with a 2xx answer, rejects with IbubblApiError otherwise. */
export async function apiRequest(o: ResolvedServerOptions, req: ApiRequest): Promise<ApiResponse> {
  const timeout = AbortSignal.timeout(req.timeoutMs)
  const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout
  const headers: Record<string, string> = { Authorization: `Bearer ${o.apiKey}`, Accept: 'application/json' }
  if (req.body !== undefined) headers['Content-Type'] = 'application/json'
  let res: Response
  try {
    res = await o.fetch(`${o.baseUrl}${req.path}`, {
      method: req.method,
      headers,
      ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
      signal,
    })
  } catch (err) {
    // The caller's own abort (stop()) is not an API error: pass its reason through.
    if (req.signal?.aborted) throw req.signal.reason
    const timedOut = timeout.aborted
    throw new IbubblApiError(0, 'connection_failed', timedOut
      ? `The iBubbl API did not answer within ${Math.round(req.timeoutMs / 1000)} s.`
      : `Could not reach the iBubbl API${err instanceof Error && err.message ? ` (${err.message})` : ''}.`)
  }
  const requestId = res.headers.get('x-request-id')
  let body: unknown = null
  let parsed = false
  try {
    const text = await res.text()
    if (text) {
      body = JSON.parse(text) as unknown
      parsed = true
    }
  } catch {
    if (req.signal?.aborted) throw req.signal.reason
    parsed = false
  }
  if (res.status >= 200 && res.status < 300) {
    if (!parsed) throw new IbubblApiError(res.status, 'unknown_error', 'The iBubbl API answered without a JSON body.', { requestId })
    return { status: res.status, body, requestId }
  }
  const detail = (body as { detail?: unknown } | null)?.detail
  const d = detail && typeof detail === 'object' && !Array.isArray(detail) ? detail as { error?: unknown; message?: unknown } : null
  const code = typeof d?.error === 'string' && /^[a-z][a-z0-9_]*$/.test(d.error) ? d.error : 'unknown_error'
  const message = typeof d?.message === 'string' && d.message ? d.message : `The iBubbl API answered ${res.status}.`
  throw new IbubblApiError(res.status, code, message, { retryAfterSeconds: parseRetryAfter(res.headers.get('retry-after'), Date.now()), requestId })
}
