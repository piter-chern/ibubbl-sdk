// The fetch wrapper every backend call goes through: the timeout from
// timeouts.ts, the dialer credential, and one mapping from any failure to a
// stable code (plan §6A error table, HTTP rows):
//   status 0 / timeout / CORS-less 500 (fetch throws) → connection_failed
//   401 token_expired                                  → token_expired (mint again)
//   401 on session routes                              → session_ended
//   429                                                → rate_limited | call_limit_reached | token_call_limit, with retry
//   4xx with an iBubbl detail.error                    → that code (errorForApi)
//   5xx with a stable iBubbl detail.error              → that code (e.g. 503 suppression_unavailable: the opt-out
//                                                        check failed; retryable with the same idempotency key)
//   other 5xx                                          → token_unavailable (token routes) / call_failed (call routes)
// Every failure is logged as backend.failure at warn, except the one refusal
// a request marks `notYet` (by-attempt's 404 not_found before the call is
// recorded, review F9): that one goes to debug, without a mapped code.

import { callLimitRetryMs, errorForApi, isDialerErrorCode } from '@ibubbl/dialer-protocol'
import type { DialerErrorCode } from '@ibubbl/dialer-protocol'
import type { Log } from '../log/logger.js'
import type { Clock, FetchLike, ResponseLike, Scheduler } from '../platform/ports.js'
import { TIMEOUTS } from './timeouts.js'
import type { BackendCall } from './timeouts.js'
import { BackendError } from './types.js'

/** Which family a route belongs to (decides the 5xx code). */
export type RouteKind = 'token' | 'call'

/** One request. */
export type RequestInit = {
  method: 'GET' | 'POST'
  body?: unknown
  credential: string | null
  kind: RouteKind
  keepalive?: boolean
  /** The one refusal that means "not there yet" here: its status and iBubbl's
   *  own `detail.error`. It still rejects, but is logged at debug instead of
   *  warn; the caller retries it and logs giving up itself. */
  notYet?: { readonly status: number; readonly code: string }
}

/** The backend client's transport. */
export type Http = {
  request<T>(call: BackendCall, path: string, init: RequestInit): Promise<T>
  /** The /embed/dialer base URL (for beacons). */
  readonly base: string
}

/** Retry-After as ms (seconds or an HTTP date), or null. */
export function parseRetryAfter(value: string | null, nowMs: number): number | null {
  if (!value) return null
  const trimmed = value.trim()
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000
  const t = Date.parse(trimmed)
  return Number.isFinite(t) ? Math.max(0, t - nowMs) : null
}

/** The `detail` object of an iBubbl error body (FastAPI's {detail: {...}}), or the body itself. */
export function errorDetail(body: unknown): Record<string, unknown> | null {
  if (!body || typeof body !== 'object') return null
  const detail = (body as { detail?: unknown }).detail
  if (detail && typeof detail === 'object' && !Array.isArray(detail)) return detail as Record<string, unknown>
  return body as Record<string, unknown>
}

/** A failed response as a BackendError (the HTTP rows of the error table). */
export function mapHttpFailure(
  status: number,
  body: unknown,
  headers: { get(name: string): string | null } | null,
  kind: RouteKind,
  nowMs: number,
): BackendError {
  const detail = errorDetail(body)
  const rawCode = typeof detail?.['error'] === 'string' ? detail['error'] : null
  const message = typeof detail?.['message'] === 'string' ? detail['message'] : `iBubbl refused the request (${status}).`
  const requestId = headers?.get('X-Request-Id') ?? null
  const source = kind === 'token' ? 'token' : 'call'
  let code: DialerErrorCode
  if (status === 0) code = 'connection_failed'
  // 401 token_expired: the dialer token expired or was released; a new mint fixes it (retryable).
  else if (status === 401 && rawCode === 'token_expired') code = 'token_expired'
  else if (status === 401 && rawCode !== 'origin_not_allowed') code = 'session_ended'
  else if (status === 429) code = rawCode === 'call_limit_reached' || rawCode === 'token_call_limit' ? rawCode : 'rate_limited'
  else if (status >= 500) code = rawCode && isDialerErrorCode(rawCode) ? rawCode : kind === 'token' ? 'token_unavailable' : 'call_failed'
  else code = errorForApi({ status, code: rawCode }, source)

  let retryAfterMs: number | null = null
  if (code === 'call_limit_reached') {
    const inS = detail?.['retry_in_s']
    retryAfterMs = typeof inS === 'number' ? inS * 1000 : callLimitRetryMs({ code, detail }, nowMs)
  } else if (status === 429 || status === 503) {
    const inS = detail?.['retry_in_s']
    retryAfterMs = parseRetryAfter(headers?.get('Retry-After') ?? null, nowMs) ?? (typeof inS === 'number' ? inS * 1000 : null)
  }
  return new BackendError(code, status === 0 ? 'Can’t reach iBubbl. Check your connection.' : message, { status, retryAfterMs, detail, requestId })
}

/** The fetch wrapper. */
export function createHttp({ baseUrl, fetch, scheduler, clock, log }: {
  baseUrl: string
  fetch: FetchLike
  scheduler: Scheduler
  clock: Clock
  log: Log
}): Http {
  const base = baseUrl.replace(/\/+$/, '') + '/embed/dialer'

  const request = async <T>(call: BackendCall, path: string, init: RequestInit): Promise<T> => {
    const timeoutMs = TIMEOUTS[call].timeoutMs
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (init.body !== undefined) headers['Content-Type'] = 'application/json'
    if (init.credential) headers['Authorization'] = `Dialer ${init.credential}`
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    let cancelTimer: () => void = () => {}
    const timedOut = new Promise<never>((_, reject) => {
      if (timeoutMs === null) return
      cancelTimer = scheduler.setTimeout(() => {
        controller?.abort()
        reject(new BackendError('connection_failed', 'iBubbl did not answer in time.', { status: 0 }))
      }, timeoutMs)
    })
    timedOut.catch(() => {})
    let res: ResponseLike
    try {
      res = await Promise.race([
        fetch(base + path, {
          method: init.method,
          headers,
          ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
          ...(controller ? { signal: controller.signal } : {}),
          ...(init.keepalive ? { keepalive: true } : {}),
          credentials: 'omit',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
        }),
        timedOut,
      ])
    } catch (err) {
      cancelTimer()
      const failure = err instanceof BackendError ? err : mapHttpFailure(0, null, null, init.kind, clock.now())
      log.warn('backend.failure', { call, path, status: 0, code: failure.code })
      throw failure
    }
    let body: unknown
    try {
      body = await Promise.race([res.json(), timedOut])
    } catch {
      body = null
    } finally {
      cancelTimer()
    }
    if (!res.ok) {
      const failure = mapHttpFailure(res.status, body, res.headers, init.kind, clock.now())
      const notYet = init.notYet
      if (notYet && res.status === notYet.status && errorDetail(body)?.['error'] === notYet.code) {
        log.debug('backend.failure', { call, path, status: res.status, not_yet: true, request_id: failure.requestId })
      } else {
        log.warn('backend.failure', { call, path, status: res.status, code: failure.code, request_id: failure.requestId })
      }
      throw failure
    }
    return body as T
  }

  return { request, base }
}
