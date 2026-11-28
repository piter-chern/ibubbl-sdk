// Retry schedules, jitter and token renewal. The renewal loop is ported from
// the dashboard's lib/softphone-token-refresh.ts and lib/embed-token-renewal.ts
// (origin/main 91bab12); the schedules are plan §6A's timeout table. Pure:
// waits, timers and randomness are injected.

// ---------------------------------------------------------------------------
// Schedules (plan §6A "One timeout table")
// ---------------------------------------------------------------------------

/** Token renewal's fast lane: waits after attempt 1, 2, 3 (then the slow lane). */
export const TOKEN_RETRY_DELAYS_MS: readonly number[] = [5_000, 15_000, 45_000]

/** Token renewal's slow lane: one attempt a minute until one works or the
 *  session is over. */
export const SLOW_LANE_MS = 60_000

/** After a 429 the next wait is at least this long (the backend's limits are
 *  per-minute windows), unless Retry-After says longer. */
export const RATE_LIMIT_WAIT_MS = 60_000

/** The dashboard softphone's lead: its device asks for a new token this long
 *  before the old one expires. */
export const TOKEN_REFRESH_LEAD_MS = 60_000

/** Ending a call on the voice service: waits between attempts (#466/#476). */
export const END_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 3_000, 4_000, ...Array<number>(9).fill(5_000)]

/** /calls/{id}/answered: one retry after this long (#73). */
export const ANSWERED_RETRY_MS = 3_000

/** GET /calls/{id}: one retry after this long. */
export const CALL_DETAILS_RETRY_MS = 1_000

/** The ring outcome (#457): attempt 2 after this long ... */
export const RING_OUTCOME_RETRY_MS = 1_000
/** ... and no answer at all after this long counts as "can't say". */
export const RING_OUTCOME_DEADLINE_MS = 3_000

/** An answered call survives a signalling outage this long (#475). */
export const CALL_SIGNALING_HOLD_MS = 30_000

/** After the device loses its registration, the one automatic re-register
 *  waits this long (plus jitter). */
export const REREGISTER_DELAY_MS = 5_000

/** Full jitter of ±30% around a wait. */
export const JITTER_RATIO = 0.3

/** A wait with ±30% jitter. `random` returns [0, 1) (Math.random's contract);
 *  the result is never negative. */
export function jittered(ms: number, random: () => number): number {
  const r = Math.min(Math.max(random(), 0), 1)
  return Math.max(0, Math.round(ms * (1 - JITTER_RATIO + 2 * JITTER_RATIO * r)))
}

/** The wait after attempt `attempt` (0-based) of a schedule; past its end,
 *  `tail` (null: no more attempts). */
export function scheduledDelay(schedule: readonly number[], attempt: number, tail: number | null): number | null {
  if (attempt < schedule.length) return schedule[attempt] ?? null
  return tail
}

// ---------------------------------------------------------------------------
// One refresh run (lib/softphone-token-refresh.ts)
// ---------------------------------------------------------------------------

/** A refresh run's outcome as health: ok, still trying, or a lane used up. */
export type TokenHealth = 'ok' | 'reconnecting' | 'offline'

/** What one refresh run needs. */
export type TokenRefreshDeps = {
  /** Waits after attempt 1, 2, ...; one more attempt than there are delays. */
  delays: readonly number[]
  fetchToken: () => Promise<string>
  updateToken: (token: string) => void | Promise<void>
  wait: (ms: number) => Promise<void>
  /** False once the owner is gone: stop without another call or report. */
  alive: () => boolean
  /** Every run that is not stopped ends with exactly one 'ok' or 'offline'.
   *  'reconnecting' comes first only from the second failure on: a single
   *  blip that the first retry fixes never shows. */
  onHealth: (health: TokenHealth, error?: unknown) => void
}

/** Fetches a token, retrying on `delays`. A loop, not recursion. */
export async function refreshTokenWithRetry(deps: TokenRefreshDeps): Promise<TokenHealth | 'stopped'> {
  for (let attempt = 0; ; attempt++) {
    if (!deps.alive()) return 'stopped'
    try {
      const token = await deps.fetchToken()
      if (!deps.alive()) return 'stopped'
      await deps.updateToken(token)
      deps.onHealth('ok')
      return 'ok'
    } catch (err) {
      if (!deps.alive()) return 'stopped'
      if (attempt >= deps.delays.length) {
        deps.onHealth('offline', err)
        return 'offline'
      }
      if (attempt >= 1) deps.onHealth('reconnecting')
      await deps.wait(deps.delays[attempt] ?? 0)
    }
  }
}

// ---------------------------------------------------------------------------
// Renewal: fast lane, slow lane, fatal, 429, run() (lib/embed-token-renewal.ts)
// ---------------------------------------------------------------------------
//
//   fast lane  — attempts after the `delays` waits;
//   slow lane  — then one attempt a minute until one works or the session
//                is over (the session's own expiry ends it: fatal);
//   fatal      — a refusal that ended the session (isFatal) stops
//                everything at once, sticky;
//   429        — the next wait is at least a minute, or Retry-After;
//   run()      — starts a renewal, or cuts the current wait short (the
//                network came back, the voice service refused the token):
//                one renewal at a time.

/** What a renewal needs. */
export type TokenRenewalDeps = {
  /** refreshTokenWithRetry (injected so tests can drive it). */
  refresh: (deps: TokenRefreshDeps) => Promise<TokenHealth | 'stopped'>
  /** The fast lane's waits. */
  delays: readonly number[]
  fetchToken: () => Promise<string>
  updateToken: (token: string) => void | Promise<void>
  /** False once the owner is gone. */
  alive: () => boolean
  /** True when the refusal ended the session (the caller already handled it). */
  isFatal: (err: unknown) => boolean
  isRateLimited: (err: unknown) => boolean
  /** 'reconnecting' from the second failure of a run, 'ok' on success,
   *  'offline' when a lane is used up. Never after a fatal refusal. */
  onHealth: (health: TokenHealth) => void
  /** Every non-fatal failed attempt, with the wait before the next one. */
  onFailure: (err: unknown, nextWaitMs: number) => void
  /** The owner's timer: timers die with the owner. */
  setTimer: (fn: () => void, ms: number) => void
  /** Retry-After of a refusal in ms, when it carries one. */
  retryAfterMs?: (err: unknown) => number | null
  /** Jitter applied to every wait (plan §6A: every backoff is jittered). */
  jitter?: (ms: number) => number
}

/** A running renewal. */
export type TokenRenewal = {
  /** Renew now; if a renewal is waiting between attempts, try at once. */
  run(): void
  isRunning(): boolean
}

/** A token renewal (one at a time). */
export function createTokenRenewal(deps: TokenRenewalDeps): TokenRenewal {
  let running = false
  let fatal = false
  let wake: (() => void) | null = null
  let lastRateLimited = false
  let lastRetryAfter: number | null = null
  let attemptInRun = 0
  let delays: readonly number[] = deps.delays
  const jitter = deps.jitter ?? ((ms: number) => ms)

  const alive = () => !fatal && deps.alive()

  const stretch = (ms: number): number => {
    let out = ms
    if (lastRateLimited) out = Math.max(out, RATE_LIMIT_WAIT_MS)
    if (lastRetryAfter !== null) out = Math.max(out, lastRetryAfter)
    return out
  }

  // A wait that run() can cut short. A wait whose timer was cleared (the
  // owner was destroyed) never resolves: the renewal simply stops there.
  const wait = (ms: number) => new Promise<void>((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      if (wake === finish) wake = null
      resolve()
    }
    wake = finish
    deps.setTimer(finish, jitter(stretch(ms)))
  })

  const fetchToken = async (): Promise<string> => {
    try {
      const token = await deps.fetchToken()
      lastRateLimited = false
      lastRetryAfter = null
      return token
    } catch (err) {
      lastRateLimited = deps.isRateLimited(err)
      lastRetryAfter = deps.retryAfterMs?.(err) ?? null
      if (deps.isFatal(err)) {
        fatal = true
        throw err
      }
      const scheduled = attemptInRun < delays.length ? (delays[attemptInRun] ?? SLOW_LANE_MS) : SLOW_LANE_MS
      attemptInRun += 1
      deps.onFailure(err, stretch(scheduled))
      throw err
    }
  }

  const loop = async () => {
    running = true
    try {
      delays = deps.delays
      for (;;) {
        attemptInRun = 0
        const result = await deps.refresh({
          delays,
          fetchToken,
          updateToken: deps.updateToken,
          wait,
          alive,
          onHealth: (health) => {
            if (!fatal) deps.onHealth(health)
          },
        })
        if (result !== 'offline' || !alive()) return
        // The slow lane: one attempt a minute (an empty schedule = one try).
        delays = []
        await wait(SLOW_LANE_MS)
        if (!alive()) return
      }
    } finally {
      running = false
      wake = null
    }
  }

  return {
    run() {
      if (fatal || !deps.alive()) return
      if (running) {
        wake?.()
        return
      }
      void loop()
    },
    isRunning: () => running,
  }
}
