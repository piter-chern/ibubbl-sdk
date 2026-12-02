// Log scrubbing: secrets and personal data out of every log line. The secret
// rules, the argument formatter and the forwarder are ported from the
// dashboard's lib/embed-dialer-log.ts (origin/main 91bab12); phone masking
// is new (plan §6A "Structured, redactable logging"). Pure: every entry
// point swallows its own errors (it runs inside other libraries' logging).
//
// Never logged, even inside a line: access tokens (JWTs), dialer
// credentials (`Dialer …`), voice-service ids (two capitals + 32 hex), launch
// tokens and URL fragments, values under token/secret/credential/password
// keys, and any other long base64url run. Phone numbers keep their last 4
// digits only (`•••• 0100`).

import type { DialerLogMessage, LogLevel } from './messages.js'

/** A scrubbed line is cut to this many characters. */
export const LOG_MAX_CHARS = 500
/** The forwarder's rate window ... */
export const LOG_WINDOW_MS = 10_000
/** ... and how many lines it lets through per window. */
export const LOG_MAX_PER_WINDOW = 20

/** What replaces a secret or a personal value. */
export const REDACTED = '[redacted]'
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
/** Keys whose values are secrets, whatever they hold. */
export const SENSITIVE_KEY = /token|secret|credential|password|authorization|signature/i

// ---------------------------------------------------------------------------
// Scrubbing
// ---------------------------------------------------------------------------

/** A log line with every secret a dialer could hold taken out. Order
 *  matters: the specific shapes first, the catch-all last. Never throws. */
export function scrubLogText(text: string): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-conversion -- JS callers may pass anything
    let out = String(text)
    // JWTs: voice access tokens (the header always starts eyJ).
    out = out.replace(/eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*/g, REDACTED)
    // The embedded dialer's credential: Dialer {session uuid}.{secret}.
    out = out.replace(/Dialer\s+[0-9a-fA-F-]{36}\.[A-Za-z0-9_-]+/g, `Dialer ${REDACTED}`)
    // The SDK's credential: Dialer t_{id}.{secret}.
    out = out.replace(/Dialer\s+t_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, `Dialer ${REDACTED}`)
    // A bare SDK token t_{id}.{secret}.
    out = out.replace(/\bt_[A-Za-z0-9-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED)
    // URL fragments: the launch token (#l=…) and anything else after a '#'.
    out = out.replace(/(https?:\/\/[^\s"'#]*)#[^\s"']*/g, '$1')
    // A launch token on its own (l=… after '#', '&' or '?').
    out = out.replace(/([#&?]l=)[A-Za-z0-9_-]+/g, `$1${REDACTED}`)
    // Voice-service ids: two capitals and 32 hex (CA… call, AC… account, PN…).
    out = out.replace(/\b[A-Z]{2}[0-9a-fA-F]{32}\b/g, REDACTED)
    // Any other long base64url run is treated as a secret, except a UUID
    // (call_id is not secret) and a run of letters and dashes (an identifier).
    out = out.replace(/[A-Za-z0-9_-]{32,}/g, (run) =>
      UUID.test(run) || /^[A-Za-z-]+$/.test(run) ? run : REDACTED,
    )
    return out.length > LOG_MAX_CHARS ? `${out.slice(0, LOG_MAX_CHARS - 1)}…` : out
  } catch {
    return '[unreadable log line]'
  }
}

/** 7 to 15 digits, optionally led by '+', with up to two of space ( ) . -
 *  between digits, not inside a longer word or number (so UUIDs, ISO times
 *  and ids are left alone). */
const PHONE_RUN = /(?<![\w.:+-])\+?\d(?:[\s().-]{0,2}\d){6,14}(?![\w:-])/g

/** A phone number reduced to its last 4 digits: `•••• 0100`. */
export function maskPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '')
  return `•••• ${digits.slice(-4)}`
}

/** Every phone-number-shaped run in a line masked to its last 4 digits. Never throws. */
export function maskPhoneNumbers(text: string): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-conversion -- JS callers may pass anything
    return String(text).replace(PHONE_RUN, (run) => maskPhone(run))
  } catch {
    return '[unreadable log line]'
  }
}

/** Secrets out, then phone numbers masked: what every SDK log string goes through. */
export function scrubText(text: string): string {
  return maskPhoneNumbers(scrubLogText(text))
}

// ---------------------------------------------------------------------------
// Formatting a logger's arguments
// ---------------------------------------------------------------------------

const MAX_DEPTH = 3
const MAX_KEYS = 30
const MAX_ITEMS = 20

function plain(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function') return '[function]'
    if (typeof value === 'bigint' || typeof value === 'symbol') return String(value)
    return value
  }
  if (value instanceof Error) return `${value.name}: ${value.message}` // never the stack
  if (seen.has(value)) return '[circular]'
  if (depth >= MAX_DEPTH) return Array.isArray(value) ? '[array]' : '[object]'
  seen.add(value)
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((v: unknown) => plain(v, depth + 1, seen))
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value).slice(0, MAX_KEYS)) {
    let item: unknown
    try {
      item = (value as Record<string, unknown>)[key]
    } catch {
      item = '[unreadable]'
    }
    out[key] = SENSITIVE_KEY.test(key) ? REDACTED : plain(item, depth + 1, seen)
  }
  return out
}

/** A logger's arguments as one line: strings as they are, errors as
 *  "Name: message", anything else as depth-limited JSON. Never throws. */
export function formatLogArgs(args: readonly unknown[]): string {
  const parts: string[] = []
  for (const arg of args) {
    if (typeof arg === 'string') {
      parts.push(arg)
      continue
    }
    try {
      const value = plain(arg, 0, new WeakSet())
      parts.push(typeof value === 'string' ? value : JSON.stringify(value) ?? String(value))
    } catch {
      parts.push('[unserializable]')
    }
  }
  return parts.join(' ')
}

// ---------------------------------------------------------------------------
// The forwarder
// ---------------------------------------------------------------------------

/** Forwards log calls, scrubbed and rate limited. */
export type LogForwarder = { forward: (level: LogLevel, args: readonly unknown[]) => void }

/** Turns log calls into ibubbl:log messages, rate limited. schedule (the
 *  owner's timer, cleared with it) sends the "dropped" line at the end of a
 *  window that dropped any; without it, that line goes out with the next
 *  line after the window. `scrub` defaults to the secret scrub; the SDK
 *  passes scrubText (secrets + phone numbers). */
export function createLogForwarder({
  post,
  now,
  schedule,
  scrub = scrubLogText,
}: {
  post: (message: DialerLogMessage) => void
  now: () => number
  schedule?: (fn: () => void, ms: number) => void
  scrub?: (text: string) => string
}): LogForwarder {
  let windowStart = Number.NEGATIVE_INFINITY
  let sent = 0
  let dropped = 0
  let flushScheduled = false

  const send = (level: LogLevel, message: string, at: number) => {
    try {
      post({ type: 'ibubbl:log', protocol: 2, level, message, at: new Date(at).toISOString() })
    } catch {
      // the page went away; nothing to tell
    }
  }

  const flushDropped = () => {
    flushScheduled = false
    if (dropped === 0) return
    const n = dropped
    dropped = 0
    send('warn', `${n} dialer log line${n === 1 ? '' : 's'} dropped (more than ${LOG_MAX_PER_WINDOW} in ${LOG_WINDOW_MS / 1000} s)`, now())
  }

  return {
    forward(level, args) {
      try {
        const t = now()
        if (t - windowStart >= LOG_WINDOW_MS) {
          flushDropped()
          windowStart = t
          sent = 0
        }
        if (sent >= LOG_MAX_PER_WINDOW) {
          dropped += 1
          if (schedule && !flushScheduled) {
            flushScheduled = true
            schedule(flushDropped, Math.max(0, windowStart + LOG_WINDOW_MS - t))
          }
          return
        }
        sent += 1
        send(level, scrub(formatLogArgs(args)), t)
      } catch {
        // never let forwarding break the caller's logging call
      }
    },
  }
}

// ---------------------------------------------------------------------------
// A loglevel logger (what the voice SDK exports as its Logger)
// ---------------------------------------------------------------------------

type LogMethod = (...args: unknown[]) => void

/** The part of a loglevel logger this uses.
 *  @internal Used by `@ibubbl/dialer`'s voice engine adapter only; left out of the public reference. */
export type LoglevelLike = {
  methodFactory: (methodName: string, level: unknown, loggerName: unknown) => LogMethod
  rebuild?: () => void
}

const INSTALLED = Symbol.for('ibubbl.embedDialerLogForwarding')
type Installed = { forward: LogForwarder['forward'] }

/** Wraps the logger's warn and error so each line also goes to forward,
 *  after the original console call. Re-installing only swaps the target.
 *  Rebuilds with loglevel's rebuild(): never setLevel(), which would write
 *  the level to the page's storage. true when installed and active. Never
 *  throws.
 *  @internal Used by `@ibubbl/dialer`'s voice engine adapter only; left out of the public reference. */
export function installLoglevelForwarding(logger: unknown, forward: LogForwarder['forward']): boolean {
  try {
    const target = logger as (LoglevelLike & { [INSTALLED]?: Installed }) | null
    if (!target || typeof target.methodFactory !== 'function') return false
    const existing = target[INSTALLED]
    if (existing) {
      existing.forward = forward
      return true
    }
    const state: Installed = { forward }
    const original = target.methodFactory
    target.methodFactory = function (this: unknown, methodName, level, loggerName) {
      const raw = original.call(this, methodName, level, loggerName)
      if (methodName !== 'warn' && methodName !== 'error') return raw
      return (...args: unknown[]) => {
        raw(...args)
        try {
          state.forward(methodName, args)
        } catch {
          // the console line already went out
        }
      }
    }
    target[INSTALLED] = state
    if (typeof target.rebuild !== 'function') return false
    target.rebuild()
    return true
  } catch {
    return false
  }
}
