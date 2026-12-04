// The public error classes. Every error the SDK throws or reports is a
// DialerError with a stable snake_case `code` (the same codes the backend
// uses) and a fixed `retryable`.

import { DIALER_ERRORS, readAllowance } from '@ibubbl/dialer-protocol'
import type { CallAllowance, DialerErrorCode } from '@ibubbl/dialer-protocol'

export { DIALER_ERRORS } from '@ibubbl/dialer-protocol'
export type { DialerErrorInfo } from '@ibubbl/dialer-protocol'
import type { EngineErrorData } from '../engine/engine.js'

/** Any error from the SDK. */
export class DialerError extends Error {
  /** The stable code, e.g. `invalid_state`, `line_not_allowed`, `call_limit_reached`. */
  readonly code: DialerErrorCode
  /** Whether trying the same thing again later can work. */
  readonly retryable: boolean
  /** The HTTP status of the backend refusal, when there was one. */
  readonly status: number | undefined
  /** The backend's request id (X-Request-Id), for support. */
  readonly requestId: string | undefined
  /** The backend's `detail` object, when it sent one. */
  readonly detail: Readonly<Record<string, unknown>> | undefined

  /**
   * A DialerError for `code`. Created by the SDK; apps only catch these.
   *
   * @hidden
   */
  constructor(code: DialerErrorCode, message: string, extras: { status?: number | null; requestId?: string | null; detail?: Readonly<Record<string, unknown>> | null } = {}) {
    super(message)
    this.name = 'DialerError'
    this.code = code
    this.retryable = DIALER_ERRORS[code].retryable
    this.status = extras.status ?? undefined
    this.requestId = extras.requestId ?? undefined
    this.detail = extras.detail ?? undefined
  }
}

/** A call over one of the account's calling limits. */
export class CallLimitReachedError extends DialerError {
  /** Which limit (the backend's name for it), when known. */
  readonly limit: string | null
  /** By how much it was exceeded, when known. */
  readonly exceeded: number | null
  /** When the reported limit frees up (ISO 8601), when known. */
  readonly retryAt: string | null
  /** Seconds until the reported limit frees up, when known. */
  readonly retryInS: number | null
  /** The limits after the refusal, when the backend sent them. */
  readonly allowance: CallAllowance | null

  /**
   * From the backend's call_limit_reached refusal. Created by the SDK; apps only catch these.
   *
   * @hidden
   */
  constructor(message: string, detail: Readonly<Record<string, unknown>> | null, retryAfterMs: number | null, extras: { status?: number | null; requestId?: string | null } = {}) {
    super('call_limit_reached', message, { ...extras, detail })
    this.name = 'CallLimitReachedError'
    const d = detail ?? {}
    this.limit = typeof d['limit'] === 'string' ? d['limit'] : null
    this.exceeded = typeof d['exceeded'] === 'number' ? d['exceeded'] : null
    this.retryAt = typeof d['retry_at'] === 'string' ? d['retry_at'] : null
    this.retryInS = typeof d['retry_in_s'] === 'number' ? d['retry_in_s'] : retryAfterMs !== null ? Math.round(retryAfterMs / 1000) : null
    this.allowance = readAllowance(d['allowance'])
  }
}

/** Too many requests; wait `retryAfterSeconds`. */
export class RateLimitedError extends DialerError {
  /** Seconds to wait before trying again, when the backend said. */
  readonly retryAfterSeconds: number | null

  /**
   * From a 429 refusal. Created by the SDK; apps only catch these.
   *
   * @hidden
   */
  constructor(message: string, retryAfterMs: number | null, extras: { status?: number | null; requestId?: string | null; detail?: Readonly<Record<string, unknown>> | null } = {}) {
    super('rate_limited', message, extras)
    this.name = 'RateLimitedError'
    this.retryAfterSeconds = retryAfterMs !== null ? Math.ceil(retryAfterMs / 1000) : null
  }
}

/** The call is live in another tab or app of the same user (the same `external_user_id`); only that session can end it. Another user's call is `call_not_found`. */
export class CallOwnedElsewhereError extends DialerError {
  /**
   * From a call_owned_elsewhere refusal. Created by the SDK; apps only catch these.
   *
   * @hidden
   */
  constructor(message: string, extras: { status?: number | null; requestId?: string | null; detail?: Readonly<Record<string, unknown>> | null } = {}) {
    super('call_owned_elsewhere', message, extras)
    this.name = 'CallOwnedElsewhereError'
  }
}

/** The browser refused to play the call's audio. Reserved: `accept()` never throws it (remote audio plays without a gesture). */
export class AudioBlockedError extends DialerError {
  /**
   * An audio_blocked error. Created by the SDK; apps only catch these.
   *
   * @hidden
   */
  constructor(message = 'The browser blocked audio. Call dialer.enableAudio() from a click.') {
    super('audio_blocked', message)
    this.name = 'AudioBlockedError'
  }
}

/** Turns the engine's error data (or anything thrown) into a public error. */
export function toDialerError(err: unknown): DialerError {
  if (err instanceof DialerError) return err
  const e = err as Partial<EngineErrorData> | null
  if (!e || e.isEngineError !== true || !e.code) {
    return new DialerError('unknown_error', err instanceof Error ? err.message : 'Unexpected error.')
  }
  const extras = { status: e.status ?? null, requestId: e.requestId ?? null, detail: e.detail ?? null }
  const message = e.message ?? e.code
  switch (e.code) {
    case 'call_limit_reached': return new CallLimitReachedError(message, e.detail ?? null, e.retryAfterMs ?? null, extras)
    case 'rate_limited': return new RateLimitedError(message, e.retryAfterMs ?? null, extras)
    case 'call_owned_elsewhere': return new CallOwnedElsewhereError(message, extras)
    case 'audio_blocked': return new AudioBlockedError(message)
    default: return new DialerError(e.code, message, extras)
  }
}

/** An error event's error as a public error: the backend's refusal when there is one with the same code (the
 *  same sentence, class, status, request id and detail as the rejection of `dialer.call()`), else the code alone. */
export const publicError = (code: DialerErrorCode, backendError: EngineErrorData | null): DialerError =>
  backendError && backendError.code === code ? toDialerError(backendError) : new DialerError(code, code)
