// Outbound calling limits: the backend's allowance and the one line a dialer
// shows about it. Ported from the dashboard's lib/embed-dialer-protocol.ts
// (origin/main 91bab12). Pure.

/** One limit: how much is used and the limit, null when it is off. */
export type AllowanceCounter = { used: number; limit: number | null }

/** A line's limit state: hard = the next call from it would be refused; soft
 *  = one of its limits is 80% used or more. */
export type AllowanceLineState = 'ok' | 'soft' | 'hard'

/** One line's limits. */
export type AllowanceLine = {
  /** The line's ID, the oldest of your lines with this number if several
   *  share it. Match it to dialer.lines[].id. Null from a backend without it.
   *  An older backend may leave it out altogether: treat absent as null. */
  line_id: string | null
  line_number: string
  /** hard: the next call from this number would be refused; soft: one of its
   *  limits is 80% used or more. */
  state: AllowanceLineState
  calls_last_minute: AllowanceCounter
  calls_last_hour: AllowanceCounter
  calls_today: AllowanceCounter
  numbers_today: AllowanceCounter
  /** This line's calls in progress at once: outbound calls placed and incoming calls answered (a call that only rings doesn't count). */
  at_once: AllowanceCounter
}

/** The backend's allowance (dialer mints, /embed/dialer/launch, /token,
 *  /calls/prepare). Shadow: counted, never refused. */
export type CallAllowance = {
  mode: 'enforce' | 'shadow'
  resets_at: string
  /** This dialer session's limits; `at_once` counts its calls in progress at once: outbound calls placed and incoming calls answered (a call that only rings doesn't count). */
  session: { calls_last_10_min: AllowanceCounter; at_once: AllowanceCounter } | null
  customer: {
    calls_today: AllowanceCounter
    numbers_today: AllowanceCounter
    /** The account's calls in progress at once: outbound calls placed and incoming calls answered (a call that only rings doesn't count). The other limits count outbound calls only. */
    at_once: AllowanceCounter
    minutes_today: AllowanceCounter
  }
  lines: AllowanceLine[]
}

const isCounter = (v: unknown): v is AllowanceCounter => {
  const c = v as AllowanceCounter | null
  return !!c && typeof c === 'object' && typeof c.used === 'number'
    && (c.limit === null || typeof c.limit === 'number')
}

const LINE_STATES: ReadonlySet<string> = new Set(['ok', 'soft', 'hard'])

/** The backend's allowance if it has the expected shape, else null (the
 *  backend sends null when it couldn't read the limits in time; a dialer
 *  never trusts more than it checks). */
export function readAllowance(value: unknown): CallAllowance | null {
  const a = value as CallAllowance | null
  if (!a || typeof a !== 'object') return null
  if (a.mode !== 'enforce' && a.mode !== 'shadow') return null
  if (typeof a.resets_at !== 'string') return null
  const c = a.customer as CallAllowance['customer'] | null | undefined
  if (!c || !isCounter(c.calls_today) || !isCounter(c.numbers_today) || !isCounter(c.at_once) || !isCounter(c.minutes_today)) return null
  const s = a.session as CallAllowance['session'] | undefined
  if (s !== null && (!s || !isCounter(s.calls_last_10_min) || !isCounter(s.at_once))) return null
  if (!Array.isArray(a.lines)) return null
  for (const l of a.lines as unknown[]) {
    const line = l as AllowanceLine | null
    if (!line || typeof line.line_number !== 'string' || !LINE_STATES.has(line.state)) return null
    if (![line.calls_last_minute, line.calls_last_hour, line.calls_today, line.numbers_today, line.at_once].every(isCounter)) return null
  }
  return a
}

/** The dialer's one line about the limits, or null (nothing to say, or the
 *  account is in shadow: no "limit reached" in the UI then). hard on every
 *  line, or a session/customer counter at its limit → a stop line; soft
 *  somewhere → a heads-up. */
export function allowanceSummary(allowance: CallAllowance | null): { level: 'warning' | 'stop'; text: string } | null {
  if (!allowance || allowance.mode !== 'enforce') return null
  const full = (c: AllowanceCounter) => c.limit !== null && c.used >= c.limit
  const c = allowance.customer
  if (full(c.calls_today) || full(c.minutes_today)) {
    return { level: 'stop', text: 'Daily call limit reached for this account. Calls resume tomorrow.' }
  }
  if (allowance.session && full(allowance.session.calls_last_10_min)) {
    return { level: 'stop', text: 'Call limit reached for this dialer. Try again in a few minutes.' }
  }
  if (allowance.lines.length > 0 && allowance.lines.every((l) => l.state === 'hard')) {
    return { level: 'stop', text: 'Call limit reached on your lines. Try again shortly.' }
  }
  if (allowance.lines.some((l) => l.state !== 'ok')) {
    return { level: 'warning', text: 'Approaching the call limit on a line.' }
  }
  return null
}

/** How long until a call_limit_reached refusal may work: the body's
 *  retry_at (Retry-After isn't readable cross-origin), or 5 s for an at-once
 *  limit (retry_at null). null for any other code. */
export function callLimitRetryMs(failure: { code: string | null; detail?: Record<string, unknown> | null }, nowMs: number): number | null {
  if (failure.code !== 'call_limit_reached') return null
  const at = failure.detail?.['retry_at']
  if (typeof at !== 'string') return 5_000
  const t = Date.parse(at)
  return Number.isFinite(t) ? Math.max(0, t - nowMs) : 5_000
}
