// Structured logging: every entry is { event, fields } with a fixed event
// name, redacted before it reaches the app's logger (or the console). The
// only file allowed to use console.*.

import { redactFields } from './redact.js'

/**
 * Log levels, most severe first.
 *
 * @inline
 */
export type LogLevelName = 'error' | 'warn' | 'info' | 'debug'

/** A logger for the SDK's structured, redacted entries. */
export type DialerLogger = SdkLogger

/** One log entry: a fixed event name and redacted fields. */
export type DialerLogEntry = LogEntry

/** A log level. */
export type DialerLogLevel = LogLevelName

const RANK: Record<LogLevelName, number> = { error: 0, warn: 1, info: 2, debug: 3 }

/**
 * Every event name the SDK logs. A new log path adds its name here and a
 * case in the redaction test.
 *
 * @inline
 */
export type LogEventName =
  | 'dialer.state'
  | 'dialer.ignored_event'
  | 'dialer.warning'
  | 'dialer.error'
  | 'call.state'
  | 'call.ignored_event'
  | 'call.error'
  | 'backend.failure'
  | 'token.refresh'
  | 'token.session_mismatch'
  | 'transport.log'
  | 'transport.event'
  | 'media.device'
  | 'beacon.sent'
  | 'effect.failed'
  | 'listener.threw'

/**
 * One structured log entry.
 *
 * @inline
 */
export type LogEntry = { readonly event: LogEventName; readonly fields: Readonly<Record<string, unknown>> }

/**
 * The app's logger: one method per level, each taking a redacted entry.
 *
 * @inline
 */
export type SdkLogger = {
  error(entry: LogEntry): void
  warn(entry: LogEntry): void
  info(entry: LogEntry): void
  debug(entry: LogEntry): void
}

/** What the layers log through. */
export type Log = {
  error(event: LogEventName, fields?: Record<string, unknown>): void
  warn(event: LogEventName, fields?: Record<string, unknown>): void
  info(event: LogEventName, fields?: Record<string, unknown>): void
  debug(event: LogEventName, fields?: Record<string, unknown>): void
  /** Whether a level would be written (to skip building expensive fields). */
  enabled(level: LogLevelName): boolean
}

const consoleLogger: SdkLogger = {
  error: (e) => console.error(`[ibubbl] ${e.event}`, e.fields),
  warn: (e) => console.warn(`[ibubbl] ${e.event}`, e.fields),
  info: (e) => console.info(`[ibubbl] ${e.event}`, e.fields),
  debug: (e) => console.debug(`[ibubbl] ${e.event}`, e.fields),
}

/** A log writing to `logger` (default: the console) at `level` and above. */
export function createLog({ logger, level = 'warn' }: { logger?: SdkLogger | undefined; level?: LogLevelName | undefined } = {}): Log {
  const sink = logger ?? consoleLogger
  const max = RANK[level]
  const write = (lvl: LogLevelName, event: LogEventName, fields: Record<string, unknown> = {}) => {
    if (RANK[lvl] > max) return
    try {
      sink[lvl]({ event, fields: redactFields(fields) })
    } catch {
      // a logger that throws must never break the SDK
    }
  }
  return {
    error: (event, fields) => write('error', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    info: (event, fields) => write('info', event, fields),
    debug: (event, fields) => write('debug', event, fields),
    enabled: (lvl) => RANK[lvl] <= max,
  }
}

const warnedOnce = new Set<string>()

/** console.warn once per page for `key`, whatever logger and level the app chose: for mistakes the
 *  app must see in development (e.g. destroy() during a ringing call, R7-1). Never throws. */
export function consoleWarnOnce(key: string, message: string): void {
  if (warnedOnce.has(key)) return
  warnedOnce.add(key)
  try {
    console.warn(`[ibubbl] ${message}`)
  } catch {
    // no console
  }
}

/** A log that writes nothing. */
export const silentLog: Log = createLog({ logger: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} }, level: 'error' })
