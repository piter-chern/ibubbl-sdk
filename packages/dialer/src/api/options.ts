// The Dialer's options and their validation.

import type { MintTokenResponse, TokenRequestReason } from '@ibubbl/dialer-protocol'
import type { LogEntry, LogLevelName, SdkLogger } from '../log/logger.js'
import { DialerError } from './errors.js'

/** What your tokenProvider is called with. */
export type TokenRequest = {
  /** The session to reuse (pass it to your server; null on a fresh start). */
  readonly sessionId: string | null
  /** Why a token is needed. */
  readonly reason: TokenRequestReason
}

/** Your server's answer: what POST /v1/dialer/tokens returned, unchanged. */
export type TokenResponse = MintTokenResponse

/** A logger for the SDK's structured, redacted entries. */
export type DialerLogger = SdkLogger

/** One log entry: a fixed event name and redacted fields. */
export type DialerLogEntry = LogEntry

/** A log level. */
export type DialerLogLevel = LogLevelName

/** Options for `new Dialer()`. */
export type DialerOptions = {
  /** Gets a dialer token from your server (which mints it with your API key). Required. */
  readonly tokenProvider: (request: TokenRequest) => Promise<TokenResponse>
  /** Play the ringtone for incoming calls (default true). */
  readonly playIncomingRingtone?: boolean
  /** Forward the voice engine's warn/error lines (scrubbed) to your logger (default false). */
  readonly debugLog?: boolean
  /** Your logger (default: the console). Entries are already redacted. */
  readonly logger?: DialerLogger
  /** The lowest level logged (default 'warn'). */
  readonly logLevel?: DialerLogLevel
  /** Where the session id is kept between page loads: 'session' (sessionStorage, default) or 'none'. */
  readonly storage?: 'session' | 'none'
  /** A "leave page?" prompt while a call rings (default true): leaving sends the caller to voicemail for everyone. */
  readonly protectRinging?: boolean
  /** A "leave page?" prompt during an answered call (default true). */
  readonly closeProtection?: boolean
  /** The iBubbl API (default https://api.ibubbl.com). */
  readonly apiBaseUrl?: string
}

/** Options after validation, with defaults. */
export type ResolvedOptions = {
  readonly tokenProvider: DialerOptions['tokenProvider']
  readonly playIncomingRingtone: boolean
  readonly debugLog: boolean
  readonly logger: DialerLogger | undefined
  readonly logLevel: DialerLogLevel
  readonly storage: 'session' | 'none'
  readonly protectRinging: boolean
  readonly closeProtection: boolean
  readonly apiBaseUrl: string
}

const LEVELS: ReadonlySet<string> = new Set(['error', 'warn', 'info', 'debug'])

const bool = (name: string, value: unknown, fallback: boolean): boolean => {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') throw new DialerError('invalid_state', `Dialer option ${name} must be a boolean.`)
  return value
}

/** Validates the options (throws DialerError invalid_state on a bad one). */
export function resolveOptions(options: DialerOptions | undefined, defaultBaseUrl: string): ResolvedOptions {
  const o = (options ?? {}) as Partial<DialerOptions>
  if (typeof o.tokenProvider !== 'function') throw new DialerError('invalid_state', 'Dialer needs a tokenProvider function.')
  if (o.logLevel !== undefined && !LEVELS.has(o.logLevel)) throw new DialerError('invalid_state', 'Dialer option logLevel must be error, warn, info or debug.')
  if (o.storage !== undefined && o.storage !== 'session' && o.storage !== 'none') throw new DialerError('invalid_state', "Dialer option storage must be 'session' or 'none'.")
  const logger = o.logger
  if (logger !== undefined && (typeof logger !== 'object' || ['error', 'warn', 'info', 'debug'].some((k) => typeof (logger as Record<string, unknown>)[k] !== 'function'))) {
    throw new DialerError('invalid_state', 'Dialer option logger needs error, warn, info and debug functions.')
  }
  const base = o.apiBaseUrl ?? defaultBaseUrl
  if (typeof base !== 'string' || !/^https?:\/\//.test(base)) throw new DialerError('invalid_state', 'Dialer option apiBaseUrl must be an http(s) URL.')
  return {
    tokenProvider: o.tokenProvider,
    playIncomingRingtone: bool('playIncomingRingtone', o.playIncomingRingtone, true),
    debugLog: bool('debugLog', o.debugLog, false),
    logger,
    logLevel: o.logLevel ?? 'warn',
    storage: o.storage ?? 'session',
    protectRinging: bool('protectRinging', o.protectRinging, true),
    closeProtection: bool('closeProtection', o.closeProtection, true),
    apiBaseUrl: base,
  }
}
